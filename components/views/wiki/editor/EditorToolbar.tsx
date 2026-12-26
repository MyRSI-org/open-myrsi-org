import React, { memo, useLayoutEffect, useRef, useState } from 'react';
import { useEditorState, type Editor } from '@tiptap/react';
import { Plugin, PluginKey } from '@tiptap/pm/state';
import Popover from '../../../shared/ui/surface/Popover';
import { useTooltip } from '../../../shared/ui/surface/Tooltip';
import type { SlashItem, SlashKey } from './editorProfile';

/**
 * The writing toolbar: every tool of a `blog` body (the operator's news and roadmap) in one bar over it, in view while
 * the post scrolls. Its host hands it to WikiEditor (`toolbar`), so no Wiki reader or other host loads it. The inserts are
 * the slash menu's own items and acts (`items`, `onInsert`), the addresses the editor's own prompt (`onAddress`).
 *
 * One tab stop: the arrow keys, Home and End move between the tools, Escape goes back to the words. A press never takes the
 * selection. A tool worked from the keyboard keeps the focus, so the next Enter is that tool's and never the post's. Undo and Redo stay in place and dim when there is nothing to undo, so no tool moves under the pointer (the one
 * place a control is dimmed and not hidden, as under the body). Its layout by width and touch is styles/wiki.css, `.wk-bar`.
 */
export type AddressKind = 'image' | 'youtube' | 'iframe' | 'link';

export interface EditorToolbarProps {
    editor: Editor;
    /** The bar's box, read by the editor to keep the menus over the words clear of it. */
    barRef: React.RefObject<HTMLDivElement | null>;
    /** This host's inserts (editorProfile `slashItemsFor`): a tool whose insert is not here is not drawn. */
    items: readonly SlashItem[];
    /** `stay`: the focus is not taken into the words. */
    onInsert: (item: SlashItem, stay: boolean) => void;
    /** Ask for an address beside the tool that was pressed. */
    onAddress: (what: AddressKind, from: HTMLElement) => void;
}

type Chain = ReturnType<Editor['chain']>;
type Align = 'left' | 'center' | 'right';

const ADDRESS_OF: Partial<Record<SlashKey, AddressKind>> = { imageAddress: 'image', youtube: 'youtube', iframe: 'iframe' };
const STYLES: readonly SlashKey[] = ['paragraph', 'heading1', 'heading2', 'heading3'];
const STYLE_FACE: Partial<Record<SlashKey, string>> = {
    heading1: 'text-[19px] font-bold', heading2: 'text-[17px] font-bold', heading3: 'text-[15px] font-semibold',
};
const CALLOUT: Partial<Record<SlashKey, string>> = { calloutInfo: 'info', calloutSuccess: 'success', calloutWarning: 'warning', calloutDanger: 'danger' };
const BLOCKS: readonly SlashKey[] = ['bulletList', 'orderedList', 'blockquote', 'codeBlock', 'horizontalRule'];
const MEDIA: readonly SlashKey[] = ['imageAddress', 'imageUpload', 'table', 'youtube', 'iframe'];
const CALLOUTS: readonly SlashKey[] = ['calloutInfo', 'calloutSuccess', 'calloutWarning', 'calloutDanger'];
const MARKS: ReadonlyArray<{ mark: 'bold' | 'italic' | 'underline' | 'strike' | 'code'; label: string; icon: string; run: (c: Chain) => Chain }> = [
    { mark: 'bold', label: 'Bold', icon: 'fa-bold', run: (c) => c.toggleBold() },
    { mark: 'italic', label: 'Italic', icon: 'fa-italic', run: (c) => c.toggleItalic() },
    { mark: 'underline', label: 'Underline', icon: 'fa-underline', run: (c) => c.toggleUnderline() },
    { mark: 'strike', label: 'Strikethrough', icon: 'fa-strikethrough', run: (c) => c.toggleStrike() },
    { mark: 'code', label: 'Inline code', icon: 'fa-code', run: (c) => c.toggleCode() },
];
const ALIGNS: ReadonlyArray<{ to: Align; label: string }> = [
    { to: 'left', label: 'Align left' }, { to: 'center', label: 'Align centre' }, { to: 'right', label: 'Align right' },
];

/** What the bar shows of the selection: plain values, so a keystroke that changes none of them draws nothing again. */
function stateOf(e: Editor) {
    const level = ([1, 2, 3] as const).find((l) => e.isActive('heading', { level: l }));
    return {
        undo: e.can().undo(),
        redo: e.can().redo(),
        style: (level ? `heading${level}` : e.isActive('paragraph') ? 'paragraph' : null) as SlashKey | null,
        bold: e.isActive('bold'), italic: e.isActive('italic'), underline: e.isActive('underline'), strike: e.isActive('strike'), code: e.isActive('code'),
        link: e.isActive('link'),
        // A paragraph or heading with no alignment of its own sits left.
        left: e.isActive({ textAlign: null }) || e.isActive({ textAlign: 'left' }),
        center: e.isActive({ textAlign: 'center' }), right: e.isActive({ textAlign: 'right' }),
        bulletList: e.isActive('bulletList'), orderedList: e.isActive('orderedList'), blockquote: e.isActive('blockquote'), codeBlock: e.isActive('codeBlock'),
        callout: e.isActive('callout') ? String(e.getAttributes('callout').variant ?? 'info') : null,
    };
}

interface ToolProps {
    id: string;
    label: string;
    icon: string;
    /** The bar's one tab stop. */
    stop: boolean;
    onStop: (id: string) => void;
    /** `byKey`: pressed from the keyboard, so the focus stays on the tool. */
    onPress: (from: HTMLElement, byKey: boolean) => void;
    /** A toggle's state; absent for a tool that only inserts. */
    pressed?: boolean;
    off?: boolean;
    asks?: boolean;
}

const Tool: React.FC<ToolProps> = ({ id, label, icon, stop, onStop, onPress, pressed, off, asks }) => {
    const { anchor, tip } = useTooltip({ label, echo: true });
    return (
        <button
            type="button"
            {...anchor}
            onMouseEnter={(e) => { if (!window.matchMedia?.('(hover: none)').matches) anchor.onMouseEnter(e); }}
            onFocus={(e) => { onStop(id); anchor.onFocus(e); }}
            onMouseDown={(e) => { e.preventDefault(); anchor.onMouseDown(); }}
            onClick={(e) => { if (!off) onPress(e.currentTarget, e.detail === 0); }}
            aria-label={label}
            aria-pressed={pressed}
            aria-disabled={off || undefined}
            aria-haspopup={asks ? 'dialog' : undefined}
            tabIndex={stop ? 0 : -1}
            data-tool={id}
            className="wk-tool"
        >
            <i className={`fa-solid ${icon}`} aria-hidden="true" />
            {tip}
        </button>
    );
};

const EditorToolbar: React.FC<EditorToolbarProps> = ({ editor, barRef, items, onInsert, onAddress }) => {
    const on = useEditorState({ editor, selector: ({ editor: e }) => stateOf(e) });
    const [stop, setStop] = useState('undo');

    // It sticks under the page's own sticky bar (PageBar), whose height moves as its words wrap. A caret moved up the page
    // stops below the two, never behind them: the editor's own scrolling by its margins, the browser's by the page's padding.
    const clearRef = useRef({ top: 5, right: 5, bottom: 5, left: 5 });
    useLayoutEffect(() => {
        const bar = barRef.current;
        if (!bar) return undefined;
        const above = document.querySelector<HTMLElement>('[data-page-bar]');
        const page = document.documentElement;
        const was = page.style.scrollPaddingTop;
        const measure = () => {
            const s = above ? window.getComputedStyle(above) : null;
            const top = above && s?.position === 'sticky' ? (parseFloat(s.top) || 0) + above.getBoundingClientRect().height : 0;
            bar.style.top = `${top}px`;
            clearRef.current.top = top + bar.offsetHeight + 8;
            page.style.scrollPaddingTop = `${clearRef.current.top}px`;
        };
        measure();
        const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
        ro?.observe(bar);
        if (above) ro?.observe(above);
        window.addEventListener('resize', measure);
        return () => { ro?.disconnect(); window.removeEventListener('resize', measure); page.style.scrollPaddingTop = was; };
    }, [barRef]);
    useLayoutEffect(() => {
        const key = new PluginKey('wikiToolbarClear');
        editor.registerPlugin(new Plugin({ key, props: { scrollThreshold: clearRef.current, scrollMargin: clearRef.current } }));
        return () => { if (!editor.isDestroyed) editor.unregisterPlugin(key); };
    }, [editor]);

    const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
        const at = e.target instanceof HTMLElement ? e.target.closest<HTMLElement>('[data-tool]') : null;
        // A held Enter is one press; Undo and Redo alone go on while it is held.
        if (e.repeat && e.key === 'Enter' && at?.dataset.tool !== 'undo' && at?.dataset.tool !== 'redo') { e.preventDefault(); return; }
        // The style menu's own keys are the menu's.
        if (!at || e.altKey || e.ctrlKey || e.metaKey) return;
        const tools = Array.from(e.currentTarget.querySelectorAll<HTMLElement>('[data-tool]'));
        const i = tools.indexOf(at);
        const to = e.key === 'ArrowRight' ? (i + 1) % tools.length
            : e.key === 'ArrowLeft' ? (i - 1 + tools.length) % tools.length
            : e.key === 'Home' ? 0
            : e.key === 'End' ? tools.length - 1
            : null;
        if (to !== null) { e.preventDefault(); tools[to].focus(); return; }
        if (e.key === 'Escape' && at.getAttribute('aria-expanded') !== 'true') { e.preventDefault(); editor.commands.focus(); }
    };

    const run = (fn: (c: Chain) => Chain, byKey: boolean) => { fn(byKey ? editor.chain() : editor.chain().focus()).run(); };
    const base = (id: string) => ({ id, stop: stop === id, onStop: setStop });
    const byKey = (keys: readonly SlashKey[]) => keys.map((k) => items.find((i) => i.key === k)).filter((i): i is SlashItem => !!i);

    const callout = (item: SlashItem, byKey: boolean) => {
        const variant = CALLOUT[item.key];
        // In a callout of another kind the press changes its kind; the slash menu's act would put one inside the other.
        if (on.callout !== null && on.callout !== variant) run((c) => c.updateAttributes('callout', { variant }), byKey);
        else onInsert(item, byKey);
    };
    const styles = byKey(STYLES);
    const inserts = (keys: readonly SlashKey[]) => {
        const shown = byKey(keys);
        return shown.length > 0 && (
            <div className="wk-bar-group">
                {shown.map((item) => {
                    const asks = ADDRESS_OF[item.key];
                    const variant = CALLOUT[item.key];
                    const pressed = variant ? on.callout === variant
                        : item.key === 'bulletList' || item.key === 'orderedList' || item.key === 'blockquote' || item.key === 'codeBlock' ? on[item.key]
                        : undefined;
                    return (
                        <Tool
                            key={item.key}
                            {...base(item.key)}
                            label={item.label}
                            // Inline code has the plain code glyph in this bar.
                            icon={item.key === 'codeBlock' ? 'fa-file-code' : item.icon}
                            pressed={pressed}
                            asks={!!asks}
                            onPress={(from, byKey) => { if (asks) onAddress(asks, from); else if (variant) callout(item, byKey); else onInsert(item, byKey); }}
                        />
                    );
                })}
            </div>
        );
    };

    return (
        <div ref={barRef} className="wk-bar-room sticky top-0 z-sticky">
            <div role="toolbar" aria-label="Writing tools" className="wk-bar" onKeyDown={onKeyDown} data-testid="wiki-editor-toolbar">
                <div className="wk-bar-row">
                    <div className="wk-bar-group">
                        <Tool {...base('undo')} label="Undo" icon="fa-rotate-left" off={!on.undo} onPress={(_, byKey) => run((c) => c.undo(), byKey)} />
                        <Tool {...base('redo')} label="Redo" icon="fa-rotate-right" off={!on.redo} onPress={(_, byKey) => run((c) => c.redo(), byKey)} />
                    </div>
                    <div className="wk-bar-group">
                        <StyleMenu {...base('style')} styles={styles} now={on.style} onChoose={onInsert} />
                    </div>
                    <div className="wk-bar-group">
                        {MARKS.map((m) => <Tool key={m.mark} {...base(m.mark)} label={m.label} icon={m.icon} pressed={on[m.mark]} onPress={(_, byKey) => run(m.run, byKey)} />)}
                        <Tool {...base('link')} label="Link" icon="fa-link" pressed={on.link} asks onPress={(from) => onAddress('link', from)} />
                    </div>
                    <div className="wk-bar-group">
                        {ALIGNS.map(({ to, label }) => (
                            <Tool
                                key={to}
                                {...base(to)}
                                label={label}
                                icon={`fa-align-${to}`}
                                pressed={on[to]}
                                // Left is how words sit with no alignment stored.
                                onPress={(_, byKey) => run((c) => (to === 'left' ? c.unsetTextAlign() : c.setTextAlign(to)), byKey)}
                            />
                        ))}
                    </div>
                </div>
                <div className="wk-bar-row">
                    {inserts(BLOCKS)}
                    {inserts(MEDIA)}
                    {inserts(CALLOUTS)}
                </div>
            </div>
        </div>
    );
};

const StyleMenu: React.FC<{
    id: string; stop: boolean; onStop: (id: string) => void; styles: readonly SlashItem[]; now: SlashKey | null; onChoose: (item: SlashItem, byKey: boolean) => void;
}> = ({ id, stop, onStop, styles, now, onChoose }) => {
    const [open, setOpen] = useState(false);
    const word = styles.find((s) => s.key === now)?.label ?? 'Style';
    return (
        <Popover
            open={open}
            onOpenChange={setOpen}
            role="menu"
            label="Text style"
            initialFocus='[aria-checked="true"]'
            trigger={(props) => (
                <button
                    type="button"
                    {...props}
                    onMouseDown={(e) => e.preventDefault()}
                    onFocus={() => onStop(id)}
                    aria-label={word === 'Style' ? 'Text style' : `Text style: ${word}`}
                    tabIndex={stop ? 0 : -1}
                    data-tool={id}
                    className="wk-tool wk-tool-style"
                >
                    <span className="flex-1 truncate text-left">{word}</span>
                    <i className="fa-solid fa-chevron-down text-[9px]" aria-hidden="true" />
                </button>
            )}
        >
            {styles.map((item) => (
                <button
                    key={item.key}
                    type="button"
                    role="menuitemradio"
                    aria-checked={item.key === now}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={(e) => { setOpen(false); onChoose(item, e.detail === 0); }}
                    className="wk-menu-item wk-style-item w-full"
                >
                    <span className={`flex-1 ${STYLE_FACE[item.key] ?? 'text-[13px]'}`}>{item.label}</span>
                    {item.key === now && <i className="fa-solid fa-check text-[11px] text-accent" aria-hidden="true" />}
                </button>
            ))}
        </Popover>
    );
};

// The host hears every keystroke and draws again; the bar draws only when what it shows moves.
export default memo(EditorToolbar);
