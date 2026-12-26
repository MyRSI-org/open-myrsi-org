// The one editor's menus, by host. Each host saves through one sanitiser profile (lib/tiptapValidate.ts); the slash menu
// offers an insert only when every node it makes is one that profile keeps, so no menu offers a node its server strips.
// Pure: no editor, no React.
import { tiptapProfileNodes, type TiptapValidatorMode } from '../../../../lib/tiptapValidate';
import { WIKI_WORDS_PER_MINUTE } from '../../../../lib/wiki/vocab';

/** A host's profile: the sanitiser profile its save path runs (`wiki` Government and the home welcome, `blog` Master
 * Control's news and roadmap, `minimal` the blurb, `lesson` a lesson, `wikiPage` a Wiki page). */
export type EditorProfile = TiptapValidatorMode;

/** The node types a host's save keeps: the server's own allowlist, read, never a second list kept here. */
export function editorProfileNodes(profile: EditorProfile): ReadonlySet<string> {
    return tiptapProfileNodes(profile);
}

export type SlashKey =
    | 'paragraph' | 'heading1' | 'heading2' | 'heading3' | 'bulletList' | 'orderedList' | 'taskList' | 'blockquote'
    | 'codeBlock' | 'horizontalRule' | 'table' | 'calloutInfo' | 'calloutSuccess' | 'calloutWarning' | 'calloutDanger'
    | 'details' | 'imageAddress' | 'imageUpload' | 'youtube' | 'iframe' | 'linkTo' | 'reading';

export interface SlashItem {
    key: SlashKey;
    label: string;
    icon: string;
    /** Words that find it besides its label. */
    keywords: readonly string[];
    /** Every node type the insert makes: offered only when the profile keeps all of them. */
    makes: readonly string[];
    /** A heading's level: offered only where the host's editor draws that level. */
    level?: 1 | 2 | 3;
    /** Offered only where the host uploads images. */
    upload?: true;
}

/** Every insert the editor knows, in the menu's order. */
export const SLASH_ITEMS: readonly SlashItem[] = [
    { key: 'paragraph', label: 'Text', icon: 'fa-paragraph', keywords: ['paragraph', 'plain'], makes: ['paragraph'] },
    { key: 'heading1', label: 'Heading 1', icon: 'fa-heading', keywords: ['title', 'h1'], makes: ['heading'], level: 1 },
    { key: 'heading2', label: 'Heading 2', icon: 'fa-heading', keywords: ['section', 'h2'], makes: ['heading'], level: 2 },
    { key: 'heading3', label: 'Heading 3', icon: 'fa-heading', keywords: ['subheading', 'h3'], makes: ['heading'], level: 3 },
    { key: 'bulletList', label: 'Bulleted list', icon: 'fa-list-ul', keywords: ['bullets', 'unordered'], makes: ['bulletList', 'listItem'] },
    { key: 'orderedList', label: 'Numbered list', icon: 'fa-list-ol', keywords: ['ordered', 'steps'], makes: ['orderedList', 'listItem'] },
    { key: 'taskList', label: 'Task list', icon: 'fa-list-check', keywords: ['checklist', 'todo', 'tick'], makes: ['taskList', 'taskItem'] },
    { key: 'blockquote', label: 'Quote', icon: 'fa-quote-left', keywords: ['blockquote', 'citation'], makes: ['blockquote'] },
    { key: 'codeBlock', label: 'Code block', icon: 'fa-code', keywords: ['code', 'monospace'], makes: ['codeBlock'] },
    { key: 'horizontalRule', label: 'Divider', icon: 'fa-minus', keywords: ['rule', 'line', 'separator'], makes: ['horizontalRule'] },
    { key: 'table', label: 'Table', icon: 'fa-table', keywords: ['grid', 'columns', 'rows'], makes: ['table', 'tableRow', 'tableHeader', 'tableCell'] },
    { key: 'calloutInfo', label: 'Callout', icon: 'fa-circle-info', keywords: ['note', 'info', 'notice'], makes: ['callout'] },
    { key: 'calloutSuccess', label: 'Success callout', icon: 'fa-circle-check', keywords: ['callout', 'done', 'good'], makes: ['callout'] },
    { key: 'calloutWarning', label: 'Warning callout', icon: 'fa-triangle-exclamation', keywords: ['callout', 'caution'], makes: ['callout'] },
    { key: 'calloutDanger', label: 'Danger callout', icon: 'fa-circle-exclamation', keywords: ['callout', 'alert'], makes: ['callout'] },
    { key: 'details', label: 'Collapsible section', icon: 'fa-chevron-down', keywords: ['details', 'toggle', 'fold', 'expand'], makes: ['details', 'detailsSummary', 'detailsContent'] },
    { key: 'imageAddress', label: 'Image from a web address', icon: 'fa-image', keywords: ['picture', 'photo', 'url'], makes: ['image'] },
    { key: 'imageUpload', label: 'Upload an image', icon: 'fa-cloud-arrow-up', keywords: ['picture', 'photo', 'file'], makes: ['image'], upload: true },
    { key: 'youtube', label: 'YouTube video', icon: 'fa-play', keywords: ['video', 'embed'], makes: ['youtube'] },
    { key: 'iframe', label: 'Embed', icon: 'fa-window-maximize', keywords: ['iframe', 'vimeo', 'spotify', 'docs', 'calendar', 'maps'], makes: ['iframe'] },
    { key: 'linkTo', label: 'Link to', icon: 'fa-link', keywords: ['wiki', 'page', 'member', 'operation', '[['], makes: ['wikilink'] },
    // A lesson's reading card (the `lesson` profile alone keeps it).
    { key: 'reading', label: 'Required reading', icon: 'fa-book-open', keywords: ['wiki', 'doctrine', 'page', 'read'], makes: ['wikireading'] },
];

export interface SlashContext {
    /** The node types the mounted editor's schema holds (an insert it cannot make is never offered). */
    schemaNodes: ReadonlySet<string>;
    /** The heading levels the host draws. */
    headingLevels: readonly number[];
    /** Whether the host uploads images. */
    canUpload: boolean;
}

/** The inserts a host's slash menu offers: each one's every node kept by the profile and held by the editor. */
export function slashItemsFor(profile: EditorProfile, ctx: SlashContext): SlashItem[] {
    const kept = editorProfileNodes(profile);
    return SLASH_ITEMS.filter((item) => item.makes.every((n) => kept.has(n) && ctx.schemaNodes.has(n))
        && (item.level === undefined || ctx.headingLevels.includes(item.level))
        && (!item.upload || ctx.canUpload));
}

/** The items the typed words find: a label or keyword starting with them first, then any holding them. */
export function matchSlashItems(items: readonly SlashItem[], query: string): SlashItem[] {
    const q = query.trim().toLowerCase();
    if (!q) return [...items];
    const words = (i: SlashItem) => [i.label.toLowerCase(), ...i.keywords];
    const starts = items.filter((i) => words(i).some((w) => w.startsWith(q) || w.split(/\s+/).some((t) => t.startsWith(q))));
    const holds = items.filter((i) => !starts.includes(i) && words(i).some((w) => w.includes(q)));
    return [...starts, ...holds];
}

/** Reading time from a word count, as the path and the reader reckon it (WIKI_WORDS_PER_MINUTE, rounded up, at least 1). */
export function readingMinutes(words: number): number {
    return Math.max(1, Math.ceil(words / WIKI_WORDS_PER_MINUTE));
}
