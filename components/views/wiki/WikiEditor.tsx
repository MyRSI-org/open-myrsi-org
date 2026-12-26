import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useEditor, useEditorState, EditorContent, type Editor } from '@tiptap/react';
import type { AnyExtension, Range } from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import Placeholder from '@tiptap/extension-placeholder';
import Image from '@tiptap/extension-image';
import Link from '@tiptap/extension-link';
import Underline from '@tiptap/extension-underline';
import TextAlign from '@tiptap/extension-text-align';
import Youtube from '@tiptap/extension-youtube';
import { Table } from '@tiptap/extension-table';
import { TableRow } from '@tiptap/extension-table-row';
import { TableCell } from '@tiptap/extension-table-cell';
import { TableHeader } from '@tiptap/extension-table-header';
import { TaskList, TaskItem } from '@tiptap/extension-list';
import { Details, DetailsSummary, DetailsContent } from '@tiptap/extension-details';
import { CharacterCount } from '@tiptap/extensions';
import { IframeExtension } from './extensions/IframeExtension';
import { CalloutExtension } from './extensions/CalloutExtension';
import { WikiLinkExtension } from './extensions/WikiLinkExtension';
import { WikiReadingExtension } from './extensions/WikiReadingExtension';
import { WikiReaderHeadingIds } from './reader/wikiHeadings';
import { normalizeEmbedSrc } from '../../../lib/embedHosts';
import { holdOpenLinkField } from '../../../lib/support/drawnRelation';
import { tiptapImageSrcOf } from '../../../lib/tiptapValidate';
import { docTableHeld, drawnDoc, type TableHold } from '../../../lib/tiptapDrawn';
import apiService from '../../../services/apiService';
import type { WikiPage } from '../../../types';
import { editorProfileNodes, readingMinutes, slashItemsFor, type EditorProfile, type SlashItem } from './editor/editorProfile';
import { LinkTrigger, SlashTrigger, type TriggerHandlers, type TriggerState } from './editor/editorTriggers';
import { BlockMove } from './editor/blockMove';
import { linkAttrsFor, PICKER_TARGET_KINDS, type PickerRow } from './editor/wikiLinkPickerModel';
import EditorPopup from './editor/EditorPopup';
import SlashMenu from './editor/SlashMenu';
import WikiLinkPicker from './editor/WikiLinkPicker';
import EditorBubble from './editor/EditorBubble';
import TableControls from './editor/TableControls';
import BlockHandle from './editor/BlockHandle';
import AddressPrompt from './editor/AddressPrompt';
import { applyOrInsertWebLink, removeWebLink, webLinkRefusal } from './editor/webLink';
import type { AddressKind, EditorToolbarProps } from './editor/EditorToolbar';
import ActionButton from '../../shared/ui/surface/ActionButton';

/**
 * The one editor, for every host. Select to format (six tools at the selection), `/` to insert (only what this host's save keeps: editorProfile `slashItemsFor`),
 * a handle in the margin to move a block, table controls on the table, and under the body Insert, Link to, Undo, Redo and the words' count. A `blog` body (the
 * operator's news and roadmap) also has the writing toolbar its host hands in (`toolbar`), which holds Undo and Redo there; no other profile has one. A Wiki
 * page's host adds the link node's two doors (`[[` and Link to), task lists and collapsible sections; a lesson's host the two doors and Add required reading,
 * which puts a reading card at the top of the body. Each host names the sanitiser profile its save runs (`profile`), and the editor holds every node that profile
 * keeps, so a body opens whole and an untouched save sends it back as it came.
 */
interface WikiEditorProps {
    content: any;
    editable: boolean;
    onSave?: (json: any) => Promise<void> | void;
    onCancel?: () => void;
    onChange?: (json: any) => void;
    /** The sanitiser profile this host's save runs (lib/tiptapValidate.ts). Government and the home welcome `wiki`, Master
     * Control's news and roadmap `blog`, the blurb `minimal`, a lesson `lesson`, a Wiki page `wikiPage`. */
    profile?: EditorProfile;
    // When set (tenant wiki/government editors), an image uploads to /api/org/upload?for=<uploadFeature> and the returned
    // short-lived SIGNED URL is inserted, normalised back to the stored KEY on save. A `blog` host uploads to the platform's.
    uploadFeature?: string;
    /** The `[[` picker's pages: the reader's own tree (a Wiki page's host; a lesson's, whose doors open only with it). */
    linkPages?: readonly WikiPage[];
    /** Whether the host holds that tree yet (a lesson's reads it on opening); the picker says so when it does not. */
    linkPagesStatus?: 'ready' | 'loading' | 'unavailable';
    onRetryLinkPages?: () => void;
    /** A reading card was added through Add required reading (the lesson's host then warns who cannot read it). */
    onReadingAdded?: (page: { id: string; title: string }) => void;
    /** The picker's other kinds (`wiki_link_targets`); the API's read unless a host passes its own. */
    readLinkTargets?: (q: string, signal: AbortSignal) => Promise<unknown>;
    /** The writing toolbar (editor/EditorToolbar.tsx), handed in so only the hosts that draw it load it; drawn on `blog` alone. */
    toolbar?: React.ComponentType<EditorToolbarProps>;
    placeholder?: string;
    /** The heading levels this host draws (the blurb and lessons draw 2 and 3). */
    headingLevels?: ReadonlyArray<1 | 2 | 3>;
    // The reader's own drawing of two nodes (components/views/wiki/reader/WikiLinkChip.tsx): the link node as its chip
    // and, on a reference page, the table with its filter and Copy. The same nodes and attributes; a reader only.
    readerNodes?: { link?: AnyExtension; table?: AnyExtension; headingIds?: AnyExtension; reading?: AnyExtension };
}

type Popup =
    | { kind: 'slash'; trigger: TriggerState }
    | { kind: 'insert' }
    | { kind: 'link'; trigger: TriggerState }
    | { kind: 'linkTo'; range: Range; words: string }
    | { kind: 'reading' }
    | { kind: 'address'; what: AddressKind; from?: HTMLElement };

const ADDRESS_WORDS = { image: 'Image address', youtube: 'YouTube address', iframe: 'Embed address', link: 'Link address' } as const;
const ALL_LEVELS: ReadonlyArray<1 | 2 | 3> = [1, 2, 3];

/** The caret on screen (a door's menu opens under it). */
function caretRect(editor: Editor): DOMRect | null {
    if (editor.isDestroyed) return null;
    try {
        const c = editor.view.coordsAtPos(editor.state.selection.from);
        return new DOMRect(c.left, c.top, Math.max(1, c.right - c.left), c.bottom - c.top);
    } catch {
        return null;
    }
}

/** The extensions a profile's editor holds: every node the profile keeps (so a body opens whole), nothing it strips. */
function extensionsFor(profile: EditorProfile, o: {
    editable: boolean; placeholder: string; headingLevels: ReadonlyArray<1 | 2 | 3>; linkDoors: boolean;
    readerNodes?: WikiEditorProps['readerNodes']; slash: { current: TriggerHandlers | null }; link: { current: TriggerHandlers | null };
}): AnyExtension[] {
    const kept = editorProfileNodes(profile);
    // A lesson's body is the blurb's nodes plus the two link nodes (lib/tiptapValidate.ts `lesson`).
    const minimal = profile === 'minimal' || profile === 'lesson';
    const out: AnyExtension[] = [
        StarterKit.configure({
            heading: { levels: [...o.headingLevels] },
            blockquote: kept.has('blockquote') ? {} : false,
            codeBlock: kept.has('codeBlock') ? {} : false,
            horizontalRule: kept.has('horizontalRule') ? {} : false,
            code: minimal ? false : {},
            strike: minimal ? false : {},
            underline: false,
            link: false,
        }),
        Placeholder.configure({ placeholder: o.placeholder }),
        CharacterCount,
        Link.configure({
            openOnClick: !o.editable,
            autolink: true,
            protocols: ['http', 'https', 'mailto'],
            HTMLAttributes: { class: minimal ? 'underline text-accent' : 'wiki-link' },
        }),
        BlockMove,
        SlashTrigger.configure({ char: '/', allowSpaces: false, allowedPrefixes: [' '], handlers: o.slash }),
    ];
    if (!minimal) {
        out.push(
            // An image of another host learns no page address from us.
            Image.configure({ inline: false, HTMLAttributes: { referrerpolicy: 'no-referrer' } }),
            Underline,
            TextAlign.configure({ types: ['heading', 'paragraph'] }),
            Youtube.configure({ inline: false, nocookie: true }),
            o.readerNodes?.table ?? Table.configure({ resizable: true }),
            TableRow, TableCell, TableHeader,
            IframeExtension,
        );
    }
    if (kept.has('callout')) out.push(CalloutExtension);
    if (profile === 'lesson') {
        // The link node and the reading card, held whatever the host may do, so a body opens whole and an untouched save
        // sends both back; `[[` only where the host opens the doors (the author may read the Wiki).
        out.push(o.readerNodes?.link ?? WikiLinkExtension, o.readerNodes?.reading ?? WikiReadingExtension);
        if (o.linkDoors) out.push(LinkTrigger.configure({ char: '[[', allowSpaces: true, allowedPrefixes: null, handlers: o.link }));
    }
    if (profile === 'wikiPage') {
        out.push(
            // The link node, as the server sent it; `[[` opens the picker that inserts a new one.
            o.readerNodes?.link ?? WikiLinkExtension,
            LinkTrigger.configure({ char: '[[', allowSpaces: true, allowedPrefixes: null, handlers: o.link }),
            TaskList,
            TaskItem.configure({ nested: true }),
            Details.configure({
                persist: true,
                HTMLAttributes: { class: 'wk-details' },
                renderToggleButton: ({ element, isOpen }) => {
                    element.setAttribute('aria-label', isOpen ? 'Close the section' : 'Open the section');
                    element.setAttribute('aria-expanded', String(isOpen));
                },
            }),
            DetailsSummary,
            DetailsContent,
            // Each top-level heading keeps the id its deep links name (the server writes ids on save; an edit keeps them).
            o.readerNodes?.headingIds ?? WikiReaderHeadingIds,
        );
    }
    return out;
}

/** What an editor is told of a stored table the draw cut (lib/tiptapDrawn.ts docTableHeld). */
const TABLE_HELD_WORDS: Readonly<Record<TableHold, string>> = {
    'too-large': 'A table on this page was too large to edit whole. It is shown cut to 100 columns, and saving the page keeps the cut.',
    'not-rows': 'A table on this page held something that was not a cell. It is shown without it, and saving the page keeps it that way.',
};

const WikiEditor: React.FC<WikiEditorProps> = ({
    content: stored, editable, onSave, onCancel, onChange, profile = 'wiki', uploadFeature, linkPages, readLinkTargets,
    placeholder = 'Write, or type / to insert', headingLevels = ALL_LEVELS, readerNodes, linkPagesStatus = 'ready', onRetryLinkPages, onReadingAdded, toolbar,
}) => {
    // A stored document's sizes, spans and class names held to their shapes before anything is drawn (lib/tiptapDrawn.ts).
    const content = useMemo(() => drawnDoc(stored), [stored]);
    // A stored table the draw had to cut: a save of what is shown keeps the cut, so an editor is told before they save.
    const tableHeld = useMemo(() => docTableHeld(stored), [stored]);
    const [isSaving, setIsSaving] = useState(false);
    const [popup, setPopup] = useState<Popup | null>(null);
    const [notice, setNotice] = useState<string | null>(null);
    const fileInputRef = useRef<HTMLInputElement>(null);
    const frameRef = useRef<HTMLDivElement>(null);
    const barRef = useRef<HTMLDivElement>(null);
    // The two typed doors hand their state here (editorTriggers.ts); every key while one is open goes first to the open
    // menu's handler (`keys`, set by the menu while it is drawn).
    const [triggers] = useState(() => {
        const keys: { current: ((e: KeyboardEvent) => boolean) | null } = { current: null };
        const handlers = (kind: 'slash' | 'link'): { current: TriggerHandlers } => ({
            current: {
                onState: (trigger) => setPopup((was) => {
                    if (trigger) return { kind, trigger };
                    return was?.kind === kind ? null : was;
                }),
                onKey: (e) => keys.current?.(e) ?? false,
            },
        });
        return { slash: handlers('slash'), link: handlers('link'), keys };
    });
    const canUpload = !!uploadFeature;
    // The link doors: a Wiki page's always; a lesson's only when its host hands the reader's tree (they may read the Wiki).
    // Fixed when the editor mounts, as its extensions are.
    const [hasLinks] = useState(() => profile === 'wikiPage' || (profile === 'lesson' && linkPages !== undefined));
    // An editable editor with the link doors draws what no page held (its unsaved links), held for a picture's filing.
    useEffect(() => (editable && hasLinks ? holdOpenLinkField() : undefined), [editable, hasLinks]);
    const small = profile === 'minimal' || profile === 'lesson';

    const editor = useEditor({
        extensions: extensionsFor(profile, { editable, placeholder, headingLevels, linkDoors: hasLinks, readerNodes, slash: triggers.slash, link: triggers.link }),
        content: content && (typeof content !== 'object' || Object.keys(content).length > 0) ? content : undefined,
        editable,
        onUpdate: onChange ? ({ editor: e }) => onChange(e.getJSON()) : undefined,
        editorProps: {
            attributes: {
                // A lesson read in the player is its body alone: no field's height or padding.
                class: profile === 'lesson' && !editable
                    ? 'wiki-editor-content max-w-none text-sm leading-[1.75] text-ink-2 focus:outline-hidden'
                    : small
                    ? 'wiki-editor-content minimal-rich-editor-content max-w-none leading-[1.75] focus:outline-hidden min-h-[120px] p-3'
                    : 'wiki-editor-content max-w-none leading-[1.75] focus:outline-hidden min-h-[60vh] md:min-h-[400px] p-4',
            },
        },
    });

    useEffect(() => {
        if (editor && !editor.isDestroyed) editor.setEditable(editable);
    }, [editor, editable]);

    useEffect(() => {
        // Skip a destroyed editor: getJSON()/setContent() on one dereferences a null
        // schema (tiptap v3 can destroy/recreate the instance across renders).
        if (editor && !editor.isDestroyed && content && (typeof content !== 'object' || Object.keys(content).length > 0)) {
            const currentContent = editor.getJSON();
            // Only update if content actually differs to prevent cursor reset
            if (JSON.stringify(currentContent) !== JSON.stringify(content)) {
                editor.commands.setContent(content);
            }
        }
    }, [content, editor]);

    const count = useEditorState({
        editor,
        selector: ({ editor: e }) => (e && !e.isDestroyed
            ? { words: e.storage.characterCount?.words() ?? 0, undo: e.can().undo(), redo: e.can().redo() }
            : { words: 0, undo: false, redo: false }),
    });

    const slashItems = useMemo(() => (editor
        ? slashItemsFor(profile, { schemaNodes: new Set(Object.keys(editor.schema.nodes)), headingLevels, canUpload })
            // The link inserts only where the doors are open (a lesson holds the nodes either way).
            .filter((item) => hasLinks || !item.makes.some((n) => n === 'wikilink' || n === 'wikireading'))
        : []), [editor, profile, headingLevels, canUpload, hasLinks]);

    const readTargets = useCallback(
        (q: string, signal: AbortSignal) => (readLinkTargets ? readLinkTargets(q, signal) : apiService.getWikiLinkTargets(q, PICKER_TARGET_KINDS, signal)),
        [readLinkTargets],
    );

    const close = useCallback(() => {
        // A typed door's words stay where they were typed; its trigger is told it closed.
        if (popup && (popup.kind === 'slash' || popup.kind === 'link')) popup.trigger.close();
        setPopup(null);
        editor?.commands.focus();
    }, [editor, popup]);

    // A press outside the popup. On a tool that asks for an address, its click swaps the prompt: closing here first would
    // send the focus into the words, and the address with it.
    const closeAway = useCallback((pressed: Node) => {
        const asks = pressed instanceof Element ? pressed.closest('[aria-haspopup="dialog"]') : null;
        if (popup && !('trigger' in popup) && asks && barRef.current?.contains(asks)) return;
        close();
    }, [close, popup]);

    const openLinkTo = useCallback(() => {
        if (!editor) return;
        const { from, to } = editor.state.selection;
        setPopup({ kind: 'linkTo', range: { from, to }, words: editor.state.doc.textBetween(from, to, ' ').slice(0, 200) });
    }, [editor]);

    // `stay`: pressed from the keyboard on the toolbar, which keeps the focus.
    const runSlash = useCallback((item: SlashItem, range?: Range, stay = false) => {
        if (!editor) return;
        setPopup(null);
        const chain = stay ? editor.chain() : editor.chain().focus();
        if (range) chain.deleteRange(range);
        switch (item.key) {
            case 'paragraph': chain.setParagraph(); break;
            case 'heading1': chain.setHeading({ level: 1 }); break;
            case 'heading2': chain.setHeading({ level: 2 }); break;
            case 'heading3': chain.setHeading({ level: 3 }); break;
            case 'bulletList': chain.toggleBulletList(); break;
            case 'orderedList': chain.toggleOrderedList(); break;
            case 'taskList': chain.toggleTaskList(); break;
            case 'blockquote': chain.toggleBlockquote(); break;
            case 'codeBlock': chain.toggleCodeBlock(); break;
            case 'horizontalRule': chain.setHorizontalRule(); break;
            case 'table': chain.insertTable({ rows: 3, cols: 3, withHeaderRow: true }); break;
            case 'calloutInfo': chain.toggleCallout({ variant: 'info' }); break;
            case 'calloutSuccess': chain.toggleCallout({ variant: 'success' }); break;
            case 'calloutWarning': chain.toggleCallout({ variant: 'warning' }); break;
            case 'calloutDanger': chain.toggleCallout({ variant: 'danger' }); break;
            case 'details': chain.setDetails(); break;
            default: break;
        }
        chain.run();
        if (item.key === 'imageAddress') setPopup({ kind: 'address', what: 'image' });
        if (item.key === 'youtube') setPopup({ kind: 'address', what: 'youtube' });
        if (item.key === 'iframe') setPopup({ kind: 'address', what: 'iframe' });
        if (item.key === 'imageUpload') fileInputRef.current?.click();
        if (item.key === 'linkTo') openLinkTo();
        if (item.key === 'reading') setPopup({ kind: 'reading' });
    }, [editor, openLinkTo]);

    const insertFromBar = useCallback((item: SlashItem, stay: boolean) => runSlash(item, undefined, stay), [runSlash]);

    // An address asked from the toolbar opens beside its tool: the caret may be scrolled away.
    const askAddress = useCallback((what: AddressKind, from: HTMLElement) => setPopup({ kind: 'address', what, from }), []);

    if (!editor) return null;

    const onFilePicked = async (e: React.ChangeEvent<HTMLInputElement>) => {
        const file = e.target.files?.[0];
        e.target.value = ''; // allow re-picking the same file
        if (!file) return;
        try {
            // Tenant wiki/gov editors upload to the ORG bucket (private: the endpoint returns a short-lived signed URL for
            // display; the KEY is persisted on save).
            if (!uploadFeature) return;
            const { url } = await apiService.uploadOrgMedia(file, uploadFeature);
            if (url) editor.chain().focus().setImage({ src: url }).run();
            setNotice(null);
        } catch (err: unknown) {
            setNotice(`The image did not upload: ${err instanceof Error && err.message ? err.message : 'try again'}.`);
        }
    };

    const pickLink = (row: PickerRow, range: Range, typed: boolean) => {
        setPopup(null);
        const node = { type: 'wikilink', attrs: linkAttrsFor(row) };
        editor.chain().focus().insertContentAt(range, typed ? [node, { type: 'text', text: ' ' }] : [node]).run();
    };

    // A reading card goes at the top of the body, after the block the caret is in (a card is a top-level block).
    const pickReading = (row: PickerRow) => {
        setPopup(null);
        if (row.type !== 'target' || row.kind !== 'page') return;
        const sel = editor.state.selection;
        const at = sel.$to.depth >= 1 ? sel.$to.after(1) : sel.to;
        editor.chain().focus().insertContentAt(at, { type: 'wikireading', attrs: { kind: 'page', id: row.id, label: row.title, title: row.title } }).run();
        onReadingAdded?.({ id: row.id, title: row.title });
    };

    const submitAddress = (what: AddressKind, raw: string): string | null => {
        if (what === 'link') {
            const refused = applyOrInsertWebLink(editor, raw);
            if (refused) return refused;
        } else if (what === 'image') {
            // The address the save keeps, asked here: one it would drop is refused now, never lost unsaid on save. A new picture is https
            // (or one of ours, root-relative), as the words say; an http one already on a page stays readable.
            const src = /^https:\/\//i.test(raw) || (raw.startsWith('/') && !raw.startsWith('//')) ? tiptapImageSrcOf(profile, raw) : null;
            if (!src) return profile === 'blog' ? 'Use an https:// address of a .png, .jpg, .gif, .webp or .avif image.' : 'Use an address starting https://';
            editor.chain().focus().setImage({ src }).run();
        } else if (what === 'youtube') {
            // The canonical embed address, not the pasted share link: the write boundary keeps only the embed allowlist's.
            const src = normalizeEmbedSrc(raw) ?? raw;
            if (!editor.chain().focus().setYoutubeVideo({ src }).run()) return 'That is not a YouTube address.';
        } else if (!editor.chain().focus().setIframe({ src: raw }).run()) {
            return 'Only YouTube, Vimeo, Google Docs and Drive, Spotify, CodePen and StackBlitz embed here.';
        }
        setPopup(null);
        return null;
    };

    const handleSave = async () => {
        if (!onSave || isSaving) return;
        setIsSaving(true);
        try {
            await onSave(editor.getJSON());
        } finally {
            setIsSaving(false);
        }
    };

    const headingLevel = ([2, 1, 3] as const).find((l) => headingLevels.includes(l)) ?? null;
    const anchorOf = (p: Popup) => {
        if ('trigger' in p) return p.trigger.rect;
        const from = p.kind === 'address' ? p.from : undefined;
        return () => from?.getBoundingClientRect() ?? caretRect(editor);
    };
    const Toolbar = editable && profile === 'blog' ? toolbar : undefined;
    // The menus over the words turn under them rather than cover the toolbar.
    const clearTop = Toolbar ? () => barRef.current?.getBoundingClientRect().bottom ?? 0 : undefined;
    const linked = popup?.kind === 'address' && popup.what === 'link' ? String(editor.getAttributes('link').href ?? '') : '';
    const editorDom = () => (editor.isDestroyed ? null : editor.view.dom);
    const shown = editable ? popup : null;

    return (
        <div className="wiki-editor" data-profile={profile}>
            {editable && canUpload && (
                <input ref={fileInputRef} type="file" accept="image/png,image/jpeg,image/webp,image/gif,image/avif" className="hidden" onChange={onFilePicked} data-testid="wiki-editor-upload" />
            )}
            {editable && tableHeld && (
                <p role="status" className="mb-1.5 text-[12.5px] text-warn" data-testid="wiki-editor-table-held">{TABLE_HELD_WORDS[tableHeld]}</p>
            )}
            {Toolbar && <Toolbar editor={editor} barRef={barRef} items={slashItems} onInsert={insertFromBar} onAddress={askAddress} />}
            <div
                ref={frameRef}
                className={`wk-editor-frame relative rounded-lg border ${Toolbar ? 'rounded-t-none ' : ''}${editable ? 'border-accent-line bg-well/60' : 'border-transparent bg-transparent'}`}
                data-editable={editable ? '' : undefined}
            >
                <EditorContent editor={editor} />
                {editable && <BlockHandle editor={editor} frame={frameRef} />}
            </div>
            {editable && (
                <>
                    <EditorBubble
                        editor={editor}
                        headingLevel={headingLevel}
                        quote={editorProfileNodes(profile).has('blockquote')}
                        onLinkTo={hasLinks ? openLinkTo : undefined}
                        clearTop={clearTop}
                        refusal={Toolbar ? (href) => webLinkRefusal(editor, href) : undefined}
                    />
                    {!small && <TableControls editor={editor} clearTop={clearTop} />}
                    <div className="wk-editor-foot mt-1.5 flex flex-wrap items-center gap-1 text-[12px]">
                        <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => setPopup({ kind: 'insert' })} className="wk-foot-btn" aria-haspopup="dialog">
                            <i className="fa-solid fa-plus" aria-hidden="true" />Insert
                        </button>
                        {hasLinks && (
                            <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={openLinkTo} className="wk-foot-btn" aria-haspopup="dialog">
                                <i className="fa-solid fa-link" aria-hidden="true" />Link to
                            </button>
                        )}
                        {hasLinks && profile === 'lesson' && (
                            <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => setPopup({ kind: 'reading' })} className="wk-foot-btn" aria-haspopup="dialog" data-testid="add-required-reading">
                                <i className="fa-solid fa-book-open" aria-hidden="true" />Add required reading
                            </button>
                        )}
                        {!Toolbar && (
                            <>
                                <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => editor.chain().focus().undo().run()} disabled={!count.undo} className="wk-foot-btn" aria-label="Undo">
                                    <i className="fa-solid fa-rotate-left" aria-hidden="true" />
                                </button>
                                <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => editor.chain().focus().redo().run()} disabled={!count.redo} className="wk-foot-btn" aria-label="Redo">
                                    <i className="fa-solid fa-rotate-right" aria-hidden="true" />
                                </button>
                            </>
                        )}
                        <span className="ml-auto font-mono text-[10.5px] text-dim" data-testid="wiki-editor-count">
                            {count.words.toLocaleString('en-GB')} {count.words === 1 ? 'word' : 'words'}
                            {!small && count.words > 0 && ` · ${readingMinutes(count.words)} min read`}
                        </span>
                    </div>
                    {notice && <p role="alert" className="mt-1.5 text-[12.5px] text-risk">{notice}</p>}
                </>
            )}
            {shown && (
                <EditorPopup
                    anchor={anchorOf(shown)}
                    onClose={closeAway}
                    label={shown.kind === 'slash' || shown.kind === 'insert' ? 'Insert' : shown.kind === 'address' ? ADDRESS_WORDS[shown.what] : shown.kind === 'reading' ? 'Add required reading' : 'Link to'}
                    width={shown.kind === 'slash' || shown.kind === 'insert' ? 300 : 420}
                    keepOpenWithin={shown.kind === 'slash' || shown.kind === 'link' ? editorDom : undefined}
                    container={() => frameRef.current?.closest<HTMLElement>('dialog, [data-surface]') ?? null}
                >
                    {shown.kind === 'slash' && (
                        <SlashMenu items={slashItems} query={shown.trigger.query} keyRef={triggers.keys} onClose={close} onChoose={(item) => runSlash(item, shown.trigger.range)} />
                    )}
                    {shown.kind === 'insert' && <SlashMenu items={slashItems} onClose={close} onChoose={(item) => runSlash(item)} />}
                    {shown.kind === 'link' && !shown.trigger.query.includes(']') && (
                        <WikiLinkPicker
                            pages={linkPages ?? []}
                            pagesStatus={linkPagesStatus}
                            onRetryPages={onRetryLinkPages}
                            readTargets={readTargets}
                            query={shown.trigger.query}
                            keyRef={triggers.keys}
                            onClose={close}
                            onPick={(row) => pickLink(row, shown.trigger.range, true)}
                        />
                    )}
                    {shown.kind === 'linkTo' && (
                        <WikiLinkPicker
                            pages={linkPages ?? []}
                            pagesStatus={linkPagesStatus}
                            onRetryPages={onRetryLinkPages}
                            readTargets={readTargets}
                            initialQuery={shown.words}
                            onClose={close}
                            onPick={(row) => pickLink(row, shown.range, false)}
                        />
                    )}
                    {shown.kind === 'reading' && (
                        <WikiLinkPicker
                            pagesOnly
                            pages={linkPages ?? []}
                            pagesStatus={linkPagesStatus}
                            onRetryPages={onRetryLinkPages}
                            readTargets={readTargets}
                            onClose={close}
                            onPick={pickReading}
                        />
                    )}
                    {shown.kind === 'address' && (
                        <AddressPrompt
                            key={shown.what}
                            label={ADDRESS_WORDS[shown.what]}
                            onCancel={close}
                            onSubmit={(v) => submitAddress(shown.what, v)}
                            {...(shown.what === 'link' ? { initial: linked, action: 'Apply', onRemove: linked ? () => { setPopup(null); removeWebLink(editor); } : undefined } : {})}
                        />
                    )}
                </EditorPopup>
            )}
            {editable && onSave && (
                <div className="wk-editor-savebar sticky bottom-0 z-10 mt-4 -mx-4 flex justify-end gap-3 border-t border-line-2 bg-ground/95 px-4 py-3 pb-[max(0.75rem,var(--bar-inset-bottom))] backdrop-blur-xs md:mx-0 md:border-t-0 md:bg-transparent md:px-0 md:backdrop-blur-none">
                    {onCancel && (
                        <ActionButton variant="ghost" size="md" className="max-md:min-h-11" disabled={isSaving} onClick={onCancel}>Cancel</ActionButton>
                    )}
                    <ActionButton variant="primary" size="md" className="max-md:min-h-11" loading={isSaving} icon={<i className="fa-solid fa-floppy-disk" aria-hidden="true" />} onClick={() => { void handleSave(); }}>
                        Save
                    </ActionButton>
                </div>
            )}
        </div>
    );
};

export default WikiEditor;
