import React, { useState } from 'react';
import { useEditorState, type Editor } from '@tiptap/react';
import { BubbleMenu } from '@tiptap/react/menus';
import { NodeSelection } from '@tiptap/pm/state';
import { CellSelection } from '@tiptap/pm/tables';
import { LINK_ADDRESS_WORDS, applyWebLink, removeWebLink } from './webLink';

/**
 * Select to format (Wiki Redesign 1p, 1): six tools at the selection, where the eye already is. Bold, italic, a web
 * link, Link to (the picker's second door, where the host keeps the link node), a heading and a quote; a tool whose
 * mark or node this host's save does not keep is not drawn. The web link opens a field here, in place.
 */
interface Props {
    editor: Editor;
    /** The heading level the tool makes (the host's first drawn level from 2). */
    headingLevel: 1 | 2 | 3 | null;
    quote: boolean;
    /** Link to: open the picker over the selection's words (absent where the host keeps no link node). */
    onLinkTo?: () => void;
    /** The foot of a bar over the words (the toolbar's), which the menu does not cover. */
    clearTop?: () => number;
    /** Why a link would not go on or not be kept, in words shown here (the toolbar's host); unset, the address's shape is all that is asked. */
    refusal?: (href: string) => string | null;
}

const Tool: React.FC<{ label: string; icon: string; active?: boolean; onClick: () => void }> = ({ label, icon, active, onClick }) => (
    <button
        type="button"
        aria-label={label}
        title={label}
        aria-pressed={active}
        onMouseDown={(e) => e.preventDefault()}
        onClick={onClick}
        className={`flex h-8 w-8 items-center justify-center rounded-md text-[12px] transition-colors ${active ? 'bg-accent/15 text-accent' : 'text-ink-2 hover:bg-ghost hover:text-ink'}`}
    >
        <i className={`fa-solid ${icon}`} aria-hidden="true" />
    </button>
);

const EditorBubble: React.FC<Props> = ({ editor, headingLevel, quote, onLinkTo, clearTop, refusal }) => {
    const [address, setAddress] = useState<string | null>(null);
    const [wrong, setWrong] = useState<string | null>(null);
    const on = useEditorState({
        editor,
        selector: ({ editor: e }) => ({
            bold: e.isActive('bold'), italic: e.isActive('italic'), link: e.isActive('link'),
            heading: headingLevel !== null && e.isActive('heading', { level: headingLevel }), quote: e.isActive('blockquote'),
        }),
    });

    const apply = () => {
        const href = (address ?? '').trim();
        if (!href) { removeWebLink(editor); setAddress(null); return; }
        const refused = refusal?.(href) ?? null;
        if (refused || !applyWebLink(editor, href)) { setWrong(refused ?? LINK_ADDRESS_WORDS); return; }
        setAddress(null);
        setWrong(null);
    };

    return (
        <BubbleMenu
            editor={editor}
            pluginKey="wikiFormat"
            options={{ placement: 'top', offset: 8, flip: clearTop ? () => ({ padding: { top: clearTop() } }) : true, shift: { padding: 16 } }}
            shouldShow={({ editor: e, state, from, to }) => {
                if (!e.isEditable || from === to) return false;
                const sel = state.selection;
                if (sel instanceof NodeSelection || sel instanceof CellSelection) return false;
                if (e.isActive('codeBlock')) return false;
                return state.doc.textBetween(from, to).trim().length > 0;
            }}
            className="wk-bubble z-dropdown flex items-center gap-0.5 rounded-[10px] border border-line-strong bg-panel p-1 shadow-lift"
            data-testid="wiki-format-bubble"
        >
            {address === null ? (
                <>
                    <Tool label="Bold" icon="fa-bold" active={on.bold} onClick={() => editor.chain().focus().toggleBold().run()} />
                    <Tool label="Italic" icon="fa-italic" active={on.italic} onClick={() => editor.chain().focus().toggleItalic().run()} />
                    <Tool label="Web link" icon="fa-globe" active={on.link} onClick={() => { setWrong(null); setAddress(editor.getAttributes('link').href ?? ''); }} />
                    {onLinkTo && <Tool label="Link to" icon="fa-link" onClick={onLinkTo} />}
                    {headingLevel !== null && (
                        <Tool label="Heading" icon="fa-heading" active={on.heading} onClick={() => editor.chain().focus().toggleHeading({ level: headingLevel }).run()} />
                    )}
                    {quote && <Tool label="Quote" icon="fa-quote-left" active={on.quote} onClick={() => editor.chain().focus().toggleBlockquote().run()} />}
                </>
            ) : (
                <form
                    className={`flex items-center gap-1.5 px-1${refusal ? ' flex-wrap' : ''}`}
                    onSubmit={(e) => { e.preventDefault(); apply(); }}
                >
                    <input
                        autoFocus
                        value={address}
                        onChange={(e) => { setAddress(e.target.value); setWrong(null); }}
                        onKeyDown={(e) => { if (e.key === 'Escape') { e.preventDefault(); setAddress(null); editor.commands.focus(); } }}
                        aria-label="Web address"
                        aria-invalid={!!wrong}
                        placeholder="https://"
                        className={`w-[220px] max-w-[60vw] rounded-md border bg-well px-2 py-1.5 text-[12.5px] text-ink outline-hidden ${wrong ? 'border-risk' : 'border-line'}`}
                    />
                    <button type="submit" className="rounded-md px-2 py-1.5 text-[12px] font-semibold text-accent hover:bg-ghost">{address.trim() ? 'Apply' : 'Remove'}</button>
                    {wrong && <span role="alert" className={refusal ? 'w-0 min-w-full pb-1 text-[12px] text-risk' : 'sr-only'}>{wrong}</span>}
                </form>
            )}
        </BubbleMenu>
    );
};

export default EditorBubble;
