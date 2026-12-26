// The editor's two typed doors (Wiki Redesign 1d and 1p): `/` opens the insert menu, `[[` the link picker. Both are the
// official Suggestion utility (@tiptap/suggestion, MIT) on our own nodes; the editor's React side draws the menus, so
// each trigger hands its state to a ref the editor owns and asks it about every key while open.
import { Extension, type Editor, type Range } from '@tiptap/core';
import { PluginKey } from '@tiptap/pm/state';
import Suggestion, { exitSuggestion } from '@tiptap/suggestion';

export interface TriggerState {
    query: string;
    range: Range;
    /** Close it (the typed words stay as they are). */
    close: () => void;
    /** Where the typed trigger sits on screen, for the menu's place. */
    rect: () => DOMRect | null;
}

export interface TriggerHandlers {
    /** Open, or moved on (null when closed). */
    onState: (state: TriggerState | null) => void;
    /** A key while open: true when the menu took it. */
    onKey: (event: KeyboardEvent) => boolean;
}

export interface TriggerOptions {
    char: string;
    /** Words may hold spaces (a page title does). */
    allowSpaces: boolean;
    /** Characters allowed before the trigger (null: any). */
    allowedPrefixes: string[] | null;
    handlers: { current: TriggerHandlers | null };
    /** Whether the trigger may open at this place. */
    allow?: (editor: Editor) => boolean;
}

/** One typed door: `name` keys its plugin, `char` opens it. */
export function createTrigger(name: string) {
    return Extension.create<TriggerOptions>({
        name,
        addOptions() {
            return { char: '/', allowSpaces: false, allowedPrefixes: [' '], handlers: { current: null } };
        },
        addProseMirrorPlugins() {
            const { char, allowSpaces, allowedPrefixes, handlers, allow } = this.options;
            const key = new PluginKey(name);
            const editor = this.editor;
            const toState = (p: { query: string; range: Range; clientRect?: (() => DOMRect | null) | null }): TriggerState => ({
                query: p.query, range: p.range, rect: () => p.clientRect?.() ?? null, close: () => exitSuggestion(editor.view, key),
            });
            return [Suggestion({
                editor,
                pluginKey: key,
                char,
                allowSpaces,
                allowedPrefixes,
                // The typed door is marked in the words while its menu is open (wiki.css .wk-trigger).
                decorationClass: 'wk-trigger',
                // Never inside code, never in a read-only editor; the host's own rule after that.
                allow: ({ editor, state, range }) => {
                    if (!editor.isEditable) return false;
                    const $from = state.doc.resolve(range.from);
                    if ($from.parent.type.spec.code) return false;
                    return allow ? allow(editor) : true;
                },
                items: () => [],
                render: () => ({
                    onStart: (p) => handlers.current?.onState(toState(p)),
                    onUpdate: (p) => handlers.current?.onState(toState(p)),
                    onExit: () => handlers.current?.onState(null),
                    onKeyDown: ({ event }) => handlers.current?.onKey(event) ?? false,
                }),
            })];
        },
    });
}

/** `/`: at the start of a block or after a space. */
export const SlashTrigger = createTrigger('wikiSlash');
/** `[[`: anywhere, and a page title's spaces stay in the words. */
export const LinkTrigger = createTrigger('wikiLinkTrigger');
