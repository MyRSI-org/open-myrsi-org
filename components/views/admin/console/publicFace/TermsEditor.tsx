import React, { useEffect, useRef } from 'react';
import { useEditor, EditorContent } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import Underline from '@tiptap/extension-underline';

// One toolbar button (an icon or a short label), active-state aware.
const TbBtn: React.FC<{ icon?: string; label?: string; title: string; onClick: () => void; active?: boolean; disabled?: boolean }> = ({ icon, label, title, onClick, active, disabled }) => (
    <button
        type="button"
        // preventDefault on mousedown so the button never steals the editor selection.
        onMouseDown={(e) => e.preventDefault()}
        onClick={onClick}
        disabled={disabled}
        className={`px-2.5 py-2 min-w-[2rem] max-md:min-h-11 rounded-md text-xs font-semibold transition-colors disabled:opacity-30 disabled:cursor-not-allowed ${active ? 'bg-accent-soft text-accent' : 'text-mute hover:text-ink hover:bg-ghost'}`}
        title={title}
        aria-label={title}
        aria-pressed={active}
    >
        {label ? label : <i className={`fa-solid ${icon}`} aria-hidden="true"></i>}
    </button>
);

// Styled by the global `.wiki-editor-content` + `.tos-content` CSS (index.css), matched to the render pages
// (TermsOfServiceView, the client's send form), so the editor looks like what clients see. Tailwind v4 runs here
// WITHOUT @tailwindcss/typography, so a `prose*` class would be a no-op.
const TOS_EDITOR_CLASS = 'wiki-editor-content tos-content grow p-4 outline-hidden overflow-y-auto min-h-[300px] max-w-none';

/**
 * Public face › Legal's editor: tiptap, the wiki's engine, deliberately minimal. It works in HTML: `value` is an HTML
 * string and `onChange` emits getHTML(), so the storage model, every render site and the write boundary's sanitizer
 * are unchanged. tiptap produces only semantic tags (h1 to h3, p, strong, em, u, s, ul, ol, li, blockquote, hr, br),
 * every one on sanitizeRichHtml's allowlist, so the formatting survives Save.
 *
 * A value from outside (the saved terms landing, Discard, the template) is put in WITHOUT an update: tiptap's own form
 * of the same HTML is not an edit, so opening the page never counts an unsaved change it did not make.
 */
export default function TermsEditor({ value, onChange }: { value: string; onChange: (html: string) => void }) {
    // The last value from outside and tiptap's own form of it: an edit undone back to that form emits the value as given, so
    // stored terms not in tiptap's form never read Unsaved once the change is undone.
    const outsideRef = useRef<{ value: string; form: string } | null>(null);
    const editor = useEditor({
        extensions: [
            StarterKit.configure({ heading: { levels: [1, 2, 3] } }),
            Underline,
        ],
        content: value || '',
        editable: true,
        onCreate: ({ editor: e }) => { outsideRef.current = { value: value || '', form: e.getHTML() }; },
        onUpdate: ({ editor: e }) => {
            const html = e.getHTML();
            const outside = outsideRef.current;
            onChange(outside && html === outside.form ? outside.value : html);
        },
        editorProps: { attributes: { class: TOS_EDITOR_CLASS, 'aria-label': 'Terms of Service' } },
    });

    // Push a value from outside into the editor. While typing `value` === getHTML() (onUpdate emits exactly that), so
    // this does nothing and never moves the caret. A destroyed editor (tiptap v3 may recreate the instance across
    // renders) is left alone: getHTML() on one dereferences a null schema.
    useEffect(() => {
        if (!editor || editor.isDestroyed) return;
        const outside = outsideRef.current;
        // The value from outside, already shown in tiptap's form (as created, or an edit undone): nothing to put in.
        if (outside && value === outside.value && editor.getHTML() === outside.form) return;
        if (value !== editor.getHTML()) {
            editor.commands.setContent(value || '', { emitUpdate: false });
            outsideRef.current = { value: value || '', form: editor.getHTML() };
        }
    }, [value, editor]);

    if (!editor) return null;

    return (
        <div className="border border-line rounded-[10px] overflow-hidden flex flex-col min-h-[400px] bg-well transition-colors focus-within:border-accent-line">
            <div className="bg-panel-2 border-b border-line-2 p-1 flex flex-wrap items-center gap-0.5" role="toolbar" aria-label="Formatting">
                <TbBtn label="H2" title="Heading" onClick={() => editor.chain().focus().toggleHeading({ level: 2 }).run()} active={editor.isActive('heading', { level: 2 })} />
                <TbBtn label="H3" title="Subheading" onClick={() => editor.chain().focus().toggleHeading({ level: 3 }).run()} active={editor.isActive('heading', { level: 3 })} />
                <TbBtn icon="fa-paragraph" title="Paragraph" onClick={() => editor.chain().focus().setParagraph().run()} active={editor.isActive('paragraph')} />
                <div className="w-px h-6 bg-line mx-1.5 self-center" />
                <TbBtn icon="fa-bold" title="Bold" onClick={() => editor.chain().focus().toggleBold().run()} active={editor.isActive('bold')} />
                <TbBtn icon="fa-italic" title="Italic" onClick={() => editor.chain().focus().toggleItalic().run()} active={editor.isActive('italic')} />
                <TbBtn icon="fa-underline" title="Underline" onClick={() => editor.chain().focus().toggleUnderline().run()} active={editor.isActive('underline')} />
                <TbBtn icon="fa-strikethrough" title="Strikethrough" onClick={() => editor.chain().focus().toggleStrike().run()} active={editor.isActive('strike')} />
                <div className="w-px h-6 bg-line mx-1.5 self-center" />
                <TbBtn icon="fa-list-ul" title="Bulleted list" onClick={() => editor.chain().focus().toggleBulletList().run()} active={editor.isActive('bulletList')} />
                <TbBtn icon="fa-list-ol" title="Numbered list" onClick={() => editor.chain().focus().toggleOrderedList().run()} active={editor.isActive('orderedList')} />
                <TbBtn icon="fa-quote-right" title="Quote" onClick={() => editor.chain().focus().toggleBlockquote().run()} active={editor.isActive('blockquote')} />
                <div className="w-px h-6 bg-line mx-1.5 self-center" />
                <TbBtn icon="fa-rotate-left" title="Undo" onClick={() => editor.chain().focus().undo().run()} disabled={!editor.can().undo()} />
                <TbBtn icon="fa-rotate-right" title="Redo" onClick={() => editor.chain().focus().redo().run()} disabled={!editor.can().redo()} />
            </div>
            <EditorContent editor={editor} />
        </div>
    );
}
