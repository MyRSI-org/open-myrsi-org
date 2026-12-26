// The Wiki's link node: its kinds, the node as stored, the walker over a document, nids and heading ids. Pure: no
// I/O, safe in the browser.
//
// The node is `wikilink { kind, id, nid, label }`, an inline atom of the `wikiPage` sanitiser profile. STORED it
// carries `{ kind, id, nid }`; only a red link (a page target with no id) carries words, so no member, subject or
// classified title survives inside a stored body (toStoredWikiLink). The `nid` is the node's own key: its link row is
// found by it, and a withheld node a reader's editor sends back is restored from the stored document by it (before
// assignNids runs, so a restored nid is never mistaken for a duplicate).
//
// The `lesson` profile adds the reading card, `wikireading { kind: 'page', id, nid, label }`, a top-level block atom
// naming one page. It IS a link node of kind page for every walker here (its row is written `required`), and every
// rebuild keeps its type (linkNodeTypeOf), so a card never turns into an inline link or back.

/** The node's type in a Tiptap document. */
export const WIKI_LINK_NODE = 'wikilink';
/** The reading card's type (the `lesson` profile's alone): a link node of kind page. */
export const WIKI_READING_NODE = 'wikireading';

/** Where a link row comes from (wiki_page_links.from_kind). A page's rows go with it; the others clear their own. */
export const WIKI_LINK_SOURCE_KINDS = ['page', 'lesson', 'op_order', 'debrief', 'staff_note', 'comms_message'] as const;
export type WikiLinkSourceKind = typeof WIKI_LINK_SOURCE_KINDS[number];

/** What a link names (wiki_page_links.to_kind). */
export const WIKI_LINK_KINDS = [
    'page', 'operation', 'member', 'unit', 'hull', 'subject', 'record', 'request', 'course', 'ship', 'blueprint', 'item',
] as const;
export type WikiLinkKind = typeof WIKI_LINK_KINDS[number];

/** The platform catalogues: asserted by existence, never by org (no organization_id). Every other kind is the org's. */
export const WIKI_CATALOGUE_LINK_KINDS: readonly WikiLinkKind[] = ['ship', 'blueprint', 'item'];

/** wiki_page_links_nid_check. */
export const WIKI_NID_PATTERN = /^[A-Za-z0-9_-]{6,32}$/;
/** wiki_page_sections_heading_id_check: a stored heading id, else `h<n>`. */
export const WIKI_HEADING_ID_PATTERN = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/;
/** wiki_page_links_to_id_check for a page target: a lower-case uuid. */
export const WIKI_PAGE_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
/** A link's target id, in characters (wiki_page_links_to_id_check). */
export const WIKI_LINK_ID_MAX = 128;
/** A red link's words, in characters (wiki_page_links_label_check). */
export const WIKI_LINK_LABEL_MAX = 200;
/** A generated nid's length (64 symbols a place: 72 bits). */
const NID_LENGTH = 12;
const NID_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-';

export const isWikiLinkKind = (x: unknown): x is WikiLinkKind =>
    typeof x === 'string' && (WIKI_LINK_KINDS as readonly string[]).includes(x);
export const isWikiLinkSourceKind = (x: unknown): x is WikiLinkSourceKind =>
    typeof x === 'string' && (WIKI_LINK_SOURCE_KINDS as readonly string[]).includes(x);
export const isValidNid = (x: unknown): x is string => typeof x === 'string' && WIKI_NID_PATTERN.test(x);
export const isValidHeadingId = (x: unknown): x is string => typeof x === 'string' && WIKI_HEADING_ID_PATTERN.test(x);

/** The node's attributes, cleaned. A reader's projection adds nothing here: title and meta are never stored. */
export interface WikiLinkAttrs {
    kind: WikiLinkKind;
    /** The target's id: a lower-case uuid for a page, else 1 to 128 characters. Absent on a red or withheld node. */
    id?: string;
    /** The node's own key; absent until assignNids gives it one. */
    nid?: string;
    /** Words: a red link's, or a new node's as the writer saw them (the walker keeps them only on a red link). */
    label?: string;
}

export interface WikiLinkNode {
    type: typeof WIKI_LINK_NODE;
    attrs: WikiLinkAttrs;
}

const isObj = (x: unknown): x is Record<string, unknown> => x !== null && typeof x === 'object' && !Array.isArray(x);

/** Words on one line: every run of whitespace one space, trimmed, cut to the bound by characters (code points). */
function oneLine(raw: unknown, max: number): string | undefined {
    if (typeof raw !== 'string') return undefined;
    const s = Array.from(raw.replace(/\s+/g, ' ').trim()).slice(0, max).join('').trim();
    return s ? s : undefined;
}

/**
 * The sanitiser's rule for a link node's attributes: an unknown kind drops the node (null); an id that does not fit
 * its kind is dropped (a page's is a uuid, read lower-case); a nid that does not fit its pattern is dropped (assignNids
 * gives a fresh one); words are one line of at most 200 characters. Any other attribute (a projection's title, meta or
 * state) is dropped. A node left with no id, no nid and no words names nothing and is dropped.
 */
export function cleanWikiLinkAttrs(raw: unknown): WikiLinkAttrs | null {
    if (!isObj(raw) || !isWikiLinkKind(raw.kind)) return null;
    const out: WikiLinkAttrs = { kind: raw.kind };
    if (typeof raw.id === 'string') {
        const id = raw.kind === 'page' ? raw.id.trim().toLowerCase() : raw.id.trim();
        if (raw.kind === 'page' ? WIKI_PAGE_ID_PATTERN.test(id) : id.length > 0 && Array.from(id).length <= WIKI_LINK_ID_MAX) out.id = id;
    }
    if (isValidNid(raw.nid)) out.nid = raw.nid;
    const label = oneLine(raw.label, WIKI_LINK_LABEL_MAX);
    if (label !== undefined) out.label = label;
    return out.id === undefined && out.nid === undefined && out.label === undefined ? null : out;
}

/**
 * The node as it is STORED: a target keeps `{ kind, id, nid }` and never words; a page with no id keeps its words (a
 * red link); anything else keeps `{ kind, nid }` (a withheld node, restored by its nid before the walk). Only a red
 * link's words ever reach the store.
 */
export function toStoredWikiLink(attrs: WikiLinkAttrs): WikiLinkAttrs {
    const base: WikiLinkAttrs = { kind: attrs.kind };
    if (attrs.id !== undefined) base.id = attrs.id;
    if (attrs.nid !== undefined) base.nid = attrs.nid;
    if (attrs.id === undefined && attrs.kind === 'page' && attrs.label !== undefined) base.label = attrs.label;
    return base;
}

/** The reading card's attributes: a link node's, of kind page only (any other kind drops the card). */
export function cleanWikiReadingAttrs(raw: unknown): WikiLinkAttrs | null {
    const attrs = cleanWikiLinkAttrs(raw);
    return attrs && attrs.kind === 'page' ? attrs : null;
}

export type WikiLinkNodeType = typeof WIKI_LINK_NODE | typeof WIKI_READING_NODE;

const isLinkNode = (n: unknown): n is { type: WikiLinkNodeType; attrs?: unknown } =>
    isObj(n) && (n.type === WIKI_LINK_NODE || n.type === WIKI_READING_NODE);

/** A link node's type as it is (a reading card stays a card); anything else reads as the inline link. */
export const linkNodeTypeOf = (node: unknown): WikiLinkNodeType =>
    (isObj(node) && node.type === WIKI_READING_NODE ? WIKI_READING_NODE : WIKI_LINK_NODE);

const attrsOfLinkNode = (node: { type: WikiLinkNodeType; attrs?: unknown }): WikiLinkAttrs | null =>
    (node.type === WIKI_READING_NODE ? cleanWikiReadingAttrs(node.attrs) : cleanWikiLinkAttrs(node.attrs));

/** Every link node in a document with its type (the card's rows are `required`), as collectWikiLinks walks. */
export function collectWikiLinkNodes(doc: unknown): Array<{ type: WikiLinkNodeType; attrs: WikiLinkAttrs }> {
    const out: Array<{ type: WikiLinkNodeType; attrs: WikiLinkAttrs }> = [];
    const visit = (node: unknown): void => {
        if (!isObj(node)) return;
        if (isLinkNode(node)) {
            const attrs = attrsOfLinkNode(node);
            if (attrs) out.push({ type: node.type, attrs });
            return;
        }
        if (Array.isArray(node.content)) for (const child of node.content) visit(child);
    };
    visit(doc);
    return out;
}

/**
 * Every link node in a document, in document order (depth first through `content[]`, the sanitiser's tree shape),
 * each with its cleaned attributes; a node whose attributes clean to nothing is skipped. Marks and attributes never
 * hold nodes. A reading card is a link node of kind page.
 */
export function collectWikiLinks(doc: unknown): WikiLinkAttrs[] {
    return collectWikiLinkNodes(doc).map((n) => n.attrs);
}

/**
 * Rebuild a document with each link node replaced by `fn(attrs, node)`: a node object to put in its place (itself, a
 * changed node, or a text node of its words), or null to drop it. `attrs` is null when the node's attributes clean to
 * nothing. Document order; pure (the input is never mutated, untouched branches are shared). A rebuilt node keeps its
 * type through `linkNodeTypeOf(node)`.
 */
export function mapWikiLinks(doc: unknown, fn: (attrs: WikiLinkAttrs | null, node: Record<string, unknown>) => unknown): unknown {
    const visit = (node: unknown): unknown => {
        if (!isObj(node)) return node;
        if (isLinkNode(node)) return fn(attrsOfLinkNode(node), node);
        if (!Array.isArray(node.content)) return node;
        return { ...node, content: node.content.map(visit).filter((c) => c !== null && c !== undefined) };
    };
    return visit(doc);
}

/** A fresh nid: 12 symbols of [A-Za-z0-9_-] from the platform's CSPRNG. */
export function newNid(): string {
    const bytes = new Uint8Array(NID_LENGTH);
    globalThis.crypto.getRandomValues(bytes);
    let s = '';
    for (const b of bytes) s += NID_ALPHABET[b & 63];
    return s;
}

/**
 * Give every link node a valid nid, unique in the document: the first node holding a nid keeps it; a node with none, a
 * malformed one or one an earlier node holds gets a fresh one. Every other attribute is cleaned (cleanWikiLinkAttrs);
 * a node that cleans to nothing is dropped. Run it after the withheld nodes are restored.
 */
export function assignNids(doc: unknown, make: () => string = newNid): unknown {
    const seen = new Set<string>();
    return mapWikiLinks(doc, (attrs, node) => {
        if (!attrs) return null;
        let nid = attrs.nid;
        for (let tries = 0; nid === undefined || seen.has(nid) || !isValidNid(nid); tries++) {
            if (tries === 100) throw new Error('assignNids: could not make a fresh nid');
            nid = make();
        }
        seen.add(nid);
        return { type: linkNodeTypeOf(node), attrs: { ...attrs, nid } };
    });
}

/**
 * A top-level heading's id: the one stored on it when it fits the pattern, else `h<n>`, n its place among the
 * top-level headings (1 for the first). The renderer gives an id-less heading the same, and 034's extractor
 * (private.wiki_page_text) and lib/wiki/bodyText.ts read the same rule, so an old page deep-links before its first
 * save. Two headings holding the same stored id keep it here (a deep link opens the first); the save path
 * (assignHeadingIds) never leaves two.
 */
export function headingIdFor(attrs: unknown, place: number): string {
    const id = isObj(attrs) ? attrs.id : undefined;
    return isValidHeadingId(id) ? id : `h${place}`;
}

/**
 * Write each top-level heading's id onto it, unique in the document; nothing else changes. Pure. A heading keeps the
 * stored id it holds when that fits the pattern and no earlier heading holds it. Any other heading (no id, a malformed
 * one, or one an earlier heading holds) gets the first id no top-level heading holds: `h<n>` (n its place, as
 * headingIdFor), else `h<n>-2`, `h<n>-3` and on. So a heading added above or after saved ones never takes a saved id, and
 * a saved heading's deep link keeps opening it.
 */
export function assignHeadingIds(doc: unknown): unknown {
    if (!isObj(doc) || !Array.isArray(doc.content)) return doc;
    const taken = new Set<string>();
    for (const node of doc.content) {
        if (isObj(node) && node.type === 'heading' && isObj(node.attrs) && isValidHeadingId(node.attrs.id)) taken.add(node.attrs.id);
    }
    const used = new Set<string>();
    let place = 0;
    const content = doc.content.map((node: unknown) => {
        if (!isObj(node) || node.type !== 'heading') return node;
        place += 1;
        const attrs = isObj(node.attrs) ? node.attrs : {};
        let id = isValidHeadingId(attrs.id) && !used.has(attrs.id) ? attrs.id : null;
        if (id === null) {
            id = `h${place}`;
            for (let k = 2; taken.has(id); k++) id = `h${place}-${k}`;
            taken.add(id);
        }
        used.add(id);
        return { ...node, attrs: { ...attrs, id } };
    });
    return { ...doc, content };
}
