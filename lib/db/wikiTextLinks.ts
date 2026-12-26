// `[[` in plain text on the server. The token layer is lib/wiki/textTokens.ts (pure); this is its server half, built on
// the Wiki's own link walk (lib/db/wikiLinks.ts) so a text's links are planned, written and projected by exactly the
// rules a page's body is.
//   - planTextLinks: a save. The source's texts become one document (each text a paragraph, the stored ones first so a
//     copied token never takes a nid from the text that holds it), walked by planWikiLinks as the writer: a kept token is
//     its nid (kept as stored, its row as the row is), a withheld one comes back by its nid, a new one lives only when its
//     target is this org's AND the writer may see it, else it is red words (a page) or plain words (any other kind). A
//     stored token the source holds no row for is words in the stored document, so it is never kept unchecked.
//   - projectTextsForReader: a read. Every text of the batch through projectDocsForReader with `rowsRequired` (a token is a
//     link only while its row says so; a forged or malformed one is its own characters): one read of the rows a source
//     kind and one resolution of every target, each kind through its own gate, never one read a token.
import { WIKI_LINK_NODE, isWikiLinkKind, type WikiLinkAttrs, type WikiLinkSourceKind } from '../wiki/linkNode.js';
import { parseTextTokens, isTextToken, textTokenOf, holdsHalfToken, withholdHalfTokens, type WikiTextPart } from '../wiki/textTokens.js';
import {
    planWikiLinks, projectDocsForReader, readLinkRows,
    type LinkRow, type WikiLinkRowWrite, type WikiLinkSource, type WikiProjectionMode,
} from './wikiLinks.js';
import type { WikiViewerCtx } from './wikiGate.js';
import type { WikiTextLink, WikiTextSegment } from '../../types.js';

const isObj = (x: unknown): x is Record<string, unknown> => x !== null && typeof x === 'object' && !Array.isArray(x);

/** A text's parts as document nodes; a token keeps its own characters beside it (`raw`) for when it reads as words. */
const nodesOf = (parts: readonly WikiTextPart[]): unknown[] =>
    parts.map((p) => (isTextToken(p) ? { type: WIKI_LINK_NODE, attrs: p.token, raw: p.raw } : { type: 'text', text: p.text }));

/** A projected or planned node's children back to words: text as it is, a link node through `link`. */
function walk(content: unknown, link: (attrs: Record<string, unknown>) => void, text: (t: string) => void): void {
    for (const n of Array.isArray(content) ? content : []) {
        if (!isObj(n)) continue;
        if (n.type === 'text' && typeof n.text === 'string') text(n.text);
        else if (n.type === WIKI_LINK_NODE && isObj(n.attrs)) link(n.attrs);
    }
}

// ── The read ────────────────────────────────────────────────────────────────────────────────────────────────────────

export interface WikiTextItem { text: string | null | undefined; source: WikiLinkSource }

/** A projected node's attributes as a segment's link (the four shapes; nothing else is carried). */
function textLinkOf(a: Record<string, unknown>): WikiTextLink {
    const kind = typeof a.kind === 'string' ? a.kind : 'page';
    const out: WikiTextLink = { kind };
    if (typeof a.nid === 'string') out.nid = a.nid;
    if (typeof a.id === 'string' && typeof a.title === 'string') {
        out.id = a.id;
        out.title = a.title;
        out.meta = typeof a.meta === 'string' ? a.meta : null;
    } else if (a.state === 'removed') {
        out.state = 'removed';
    } else if (kind === 'page' && typeof a.label === 'string') {
        out.label = a.label;
    }
    return out;
}

function segmentsOf(doc: unknown): WikiTextSegment[] {
    const out: WikiTextSegment[] = [];
    walk(isObj(doc) ? doc.content : null, (a) => out.push({ link: textLinkOf(a) }), (t) => {
        const last = out[out.length - 1];
        if (last && 'text' in last) out[out.length - 1] = { text: last.text + t };
        else if (t) out.push({ text: t });
    });
    return out;
}

/**
 * Each text as this reader may read it: null for a text holding no token and no half token (it is sent as it is), else
 * its segments (a half token, words that open a token and are not one whole, the withheld `{ kind }` for every reader). A
 * token is a link only while its source holds a row for its nid (one without that names an id or a nid is withheld,
 * never its characters); a target the reader may not read is the uniform withheld `{ kind, nid }`. One batch for every
 * text (the rows a source kind, every target once). A text whose source's rows the batch could not all read has every
 * link withheld and its index goes to `onUnavailable`. A failed read throws.
 */
export async function projectTextsForReader(
    organizationId: string,
    viewer: WikiViewerCtx | null | undefined,
    items: readonly WikiTextItem[],
    mode: WikiProjectionMode = { kind: 'reader' },
    opts: { onUnavailable?: (index: number) => void } = {},
): Promise<Array<WikiTextSegment[] | null>> {
    if (!organizationId) throw new Error('projectTextsForReader: organizationId is required');
    const parts = items.map((it) => parseTextTokens(it.text));
    const asked = items.map((_, i) => i).filter((i) => parts[i].some(isTextToken));
    // A text with no whole token is sent as it is, unless it holds a half token: that reads withheld, with no read.
    const out: Array<WikiTextSegment[] | null> = items.map((it) => (holdsHalfToken(it.text) ? withholdHalfTokens([{ text: String(it.text) }]) : null));
    if (asked.length === 0) return out;
    const projected = await projectDocsForReader(organizationId, viewer,
        asked.map((i) => ({ doc: { type: 'doc', content: nodesOf(parts[i]) }, source: items[i].source })), mode,
        { rowsRequired: true, onCut: (n) => opts.onUnavailable?.(asked[n]) });
    asked.forEach((i, n) => { out[i] = withholdHalfTokens(segmentsOf(projected[n])); });
    return out;
}

/** One text as this reader may read it (projectTextsForReader for one). */
export async function projectTextForReader(
    organizationId: string, viewer: WikiViewerCtx | null | undefined, text: string | null | undefined, source: WikiLinkSource,
): Promise<WikiTextSegment[] | null> {
    const [out] = await projectTextsForReader(organizationId, viewer, [{ text, source }]);
    return out;
}

/** The projection for a reader outside the source's org (an accepted ally on a joint operation): every link withheld. */
export const OUTSIDER_TEXT_MODE: WikiProjectionMode = Object.freeze({ kind: 'outsider', pageIds: new Set<string>(), maxLevel: -1, travellingCaveatIds: new Set<number>() });

/** Every token of a text withheld, with no read (a projection that failed: the editor still round-trips each by its nid). */
export function withheldSegmentsOf(text: string | null | undefined): WikiTextSegment[] | null {
    const parts = parseTextTokens(text);
    if (!parts.some(isTextToken) && !holdsHalfToken(text)) return null;
    return withholdHalfTokens(parts.map((p) => (isTextToken(p)
        ? { link: { kind: p.token.kind, ...(p.token.nid === undefined ? {} : { nid: p.token.nid }) } }
        : { text: p.text })));
}

// ── The save ────────────────────────────────────────────────────────────────────────────────────────────────────────

/** One text of a source: as stored, and as sent (undefined: not part of this save, kept as it is). */
export interface WikiTextField { stored: string | null | undefined; sent?: string | null }

export interface WikiTextPlan {
    /** Each field's text to store, in the fields' order; undefined for a field not sent. */
    texts: Array<string | undefined>;
    /** The source's link rows, every field's (written WITH the texts: writeTextAndLinks, 052). */
    rows: WikiLinkRowWrite[];
}

/** The stored text as the walk may keep it: a token whose nid the source holds no row for is words, never kept unchecked. */
function storedParts(text: string | null | undefined, rows: ReadonlyMap<string, LinkRow>): WikiTextPart[] {
    return parseTextTokens(text).map((p) => (isTextToken(p) && !(p.token.nid !== undefined && rows.has(p.token.nid)) ? { text: p.raw } : p));
}

/**
 * The save path of a plain-text source's texts (every text of the source, so no row of a text not sent is lost): the
 * texts to store and the rows to write. `fromId` null is a create (nothing is kept). The caller writes the texts and the
 * rows as one (writeTextAndLinks; a create, its rows after the insert); a failed read throws.
 */
export async function planTextLinks(
    organizationId: string,
    writer: WikiViewerCtx | null | undefined,
    fromKind: Exclude<WikiLinkSourceKind, 'page'>,
    fromId: string | null,
    fields: readonly WikiTextField[],
): Promise<WikiTextPlan> {
    if (!organizationId) throw new Error('planTextLinks: organizationId is required');
    const source: WikiLinkSource | null = fromId ? { fromKind, fromId } : null;
    const rows = source ? ((await readLinkRows(organizationId, fromKind, [source.fromId])).get(source.fromId) ?? new Map<string, LinkRow>()) : new Map<string, LinkRow>();
    const stored = fields.map((f) => storedParts(f.stored, rows));
    const incoming = fields.map((f, i) => (f.sent === undefined ? stored[i] : parseTextTokens(f.sent)));
    // The texts not sent first: their nids are the stored ones and keep them (assignNids keeps a nid's first holder).
    const order = [...fields.keys()].sort((a, b) => Number(fields[a].sent !== undefined) - Number(fields[b].sent !== undefined) || a - b);
    const docOf = (parts: WikiTextPart[][]) => ({
        type: 'doc',
        content: order.map((i) => ({ type: 'paragraph', attrs: { field: i }, content: nodesOf(parts[i]) })),
    });
    const plan = await planWikiLinks(organizationId, writer, docOf(incoming), docOf(stored), source);
    const texts: Array<string | undefined> = fields.map(() => undefined);
    const content = isObj(plan.doc) && Array.isArray(plan.doc.content) ? plan.doc.content : [];
    for (const para of content) {
        if (!isObj(para) || !isObj(para.attrs) || typeof para.attrs.field !== 'number') continue;
        const i = para.attrs.field;
        if (fields[i]?.sent === undefined) continue;
        let words = '';
        walk(para.content, (a) => { if (isWikiLinkKind(a.kind)) words += textTokenOf(a as unknown as WikiLinkAttrs); }, (t) => { words += t; });
        texts[i] = words;
    }
    return { texts, rows: plan.rows };
}
