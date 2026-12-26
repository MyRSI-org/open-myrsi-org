// `[[` in plain text. Pure: no I/O, safe in the browser (the screens and the textarea's picker use it; the
// server's half is lib/db/wikiTextLinks.ts).
//
// A plain-text source keeps each link as a token in its words: `[[kind:id#nid|words]]`, every part but the kind optional,
// each in its link node's shape (lib/wiki/linkNode.ts).
//   - STORED (the save path writes it): a target `[[kind:id#nid]]`, never words; a red link `[[page#nid|words]]`.
//   - SENT by a writer: a new link `[[kind:id|words]]` (the picker's: no nid, the server gives one, and the words are what a
//     link the writer may not make saves as); a red link `[[page|words]]`; a text as the editor was given it (below).
//   - GIVEN to a reader (editableTextOf over the reader's projection): live `[[kind:id#nid|title]]`, red `[[page#nid|words]]`,
//     withheld and removed `[[kind#nid]]` (no id, no title, no words), so a save restores what the reader could not see by
//     its nid and keeps every other link by its nid.
// Anything else in double brackets is words: an unknown kind, a part out of its shape, words holding a bracket or a line
// break; but a run that opens a link kind's token (`[[kind:` or `[[kind#`) and is not one whole (a half token) is never
// sent as its characters, which could name a target: it reads as the withheld `{ kind }` (withholdHalfTokens) and as its
// kind word outside (textForOutsiders). A save cleans only the words between tokens (cleanTextWords), so it never cuts one.
// A screen draws the server's segments, never its own parse of a text: a stored token the server holds no row for is
// withheld (or, a token of words alone, its words; lib/db/wikiLinks.ts `rowsRequired`), and only the server knows which.
import { cleanWikiLinkAttrs, isWikiLinkKind, WIKI_LINK_LABEL_MAX, type WikiLinkAttrs } from './linkNode.js';
import type { WikiTextLink, WikiTextSegment } from '../../types.js';

/** One token: the kind, then `:id`, `#nid` and `|words`, each optional, in that order. */
const TOKEN_RE = /\[\[([a-z]{1,16})(?::([A-Za-z0-9-]{1,128}))?(?:#([A-Za-z0-9_-]{6,32}))?(?:\|([^[\]\r\n]{1,400}))?\]\]/g;

/** A stretch of a text: words, or a token with its cleaned attributes and its own characters. */
export type WikiTextPart = { text: string } | { token: WikiLinkAttrs; raw: string };

export const isTextToken = (p: WikiTextPart): p is { token: WikiLinkAttrs; raw: string } => 'token' in p;

function pushText(out: WikiTextPart[], text: string): void {
    if (!text) return;
    const last = out[out.length - 1];
    if (last && !isTextToken(last)) out[out.length - 1] = { text: last.text + text };
    else out.push({ text });
}

/**
 * A text's words and tokens, in order (adjacent words merged). A token is kept only when every part it carries survives
 * its node's cleaning (a page's id a uuid, read lower-case; a nid in its pattern; words on one line, at most 200
 * characters); any other bracketed run is words, character for character.
 */
export function parseTextTokens(text: unknown): WikiTextPart[] {
    if (typeof text !== 'string' || text === '') return [];
    const out: WikiTextPart[] = [];
    let at = 0;
    for (const m of text.matchAll(TOKEN_RE)) {
        const [raw, kind, id, nid, label] = m;
        const attrs = isWikiLinkKind(kind) ? cleanWikiLinkAttrs({ kind, id, nid, label }) : null;
        const whole = attrs !== null && (id === undefined || attrs.id !== undefined) && (nid === undefined || attrs.nid !== undefined)
            && (label === undefined || attrs.label !== undefined);
        if (!whole) continue;
        pushText(out, text.slice(at, m.index));
        out.push({ token: attrs, raw });
        at = (m.index ?? 0) + raw.length;
    }
    pushText(out, text.slice(at));
    return out;
}

/** Does this text hold a token at all? */
export const holdsTextTokens = (text: unknown): boolean => parseTextTokens(text).some(isTextToken);

/**
 * A text with `clean` run on its words alone, each whole token kept as its own characters: a field's cleaning (its HTML
 * strip) never cuts a token in half or takes one out with the words around it.
 */
export function cleanTextWords(text: string, clean: (words: string) => string): string {
    return parseTextTokens(text).map((p) => (isTextToken(p) ? p.raw : clean(p.text))).join('');
}

/** A half token in words: `[[kind:` or `[[kind#`, then what a token's id, nid and words could hold, and up to its close. */
const HALF_TOKEN_RE = /\[\[([a-z]{1,16})[:#][A-Za-z0-9_:#-]*(?:\|[^[\]\r\n]{0,400})?\]{0,2}/g;

/** Does this text hold a half token of a link kind (words that open a token and are not one whole)? */
export const holdsHalfToken = (text: unknown): boolean =>
    typeof text === 'string' && text.includes('[[') && [...text.matchAll(HALF_TOKEN_RE)].some((m) => isWikiLinkKind(m[1]));

/**
 * Segments with every half token in their words as the uniform withheld `{ kind }`: a text cut or mangled before a save's
 * walk could keep its token holds the target's id, its nid and the start of its title, and no row says what it is.
 */
export function withholdHalfTokens(segments: readonly WikiTextSegment[]): WikiTextSegment[] {
    const out: WikiTextSegment[] = [];
    const words = (t: string) => {
        if (!t) return;
        const last = out[out.length - 1];
        if (last && 'text' in last) out[out.length - 1] = { text: last.text + t };
        else out.push({ text: t });
    };
    for (const s of segments) {
        if ('link' in s) { out.push(s); continue; }
        let at = 0;
        for (const m of s.text.matchAll(HALF_TOKEN_RE)) {
            if (!isWikiLinkKind(m[1])) continue;
            words(s.text.slice(at, m.index));
            out.push({ link: { kind: m[1] } });
            at = (m.index ?? 0) + m[0].length;
        }
        words(s.text.slice(at));
    }
    return out;
}

/** Words as a token carries them: no bracket, no line break, one line, at most 200 characters. */
function tokenWords(raw: unknown): string | undefined {
    if (typeof raw !== 'string') return undefined;
    const s = Array.from(raw.replace(/[[\]]/g, ' ').replace(/\s+/g, ' ').trim()).slice(0, WIKI_LINK_LABEL_MAX).join('').trim();
    return s || undefined;
}

/** A token's characters: `[[kind:id#nid|words]]`, each part only when it is there. */
export function textTokenOf(attrs: { kind: string; id?: string; nid?: string; label?: string }): string {
    const words = tokenWords(attrs.label);
    return `[[${attrs.kind}${attrs.id ? `:${attrs.id}` : ''}${attrs.nid ? `#${attrs.nid}` : ''}${words ? `|${words}` : ''}]]`;
}

/**
 * A text kept for another writer's walk (a series' brief, which the fill walks as its creator): a token that names a target keeps
 * its kind, id and nid and loses its words. A reader's editor carries each live link's title and a link its writer may not make
 * saves as its words, so otherwise a title that writer cannot read reaches every reader of what they write. A red link and a
 * withheld token name no target and keep what they have.
 */
export function textWithoutTargetWords(text: string): string {
    return parseTextTokens(text).map((p) => {
        if (!isTextToken(p)) return p.text;
        return p.token.id === undefined ? p.raw : textTokenOf({ kind: p.token.kind, id: p.token.id, nid: p.token.nid });
    }).join('');
}

/** A projected link as the editor round-trips it: live with its title as words, red with its words, else kind and nid alone. */
function editableToken(l: WikiTextLink): string {
    if (l.id && l.title) return textTokenOf({ kind: l.kind, id: l.id, nid: l.nid, label: l.title });
    if (l.state !== 'removed' && l.kind === 'page' && !l.id && l.label) return textTokenOf({ kind: 'page', nid: l.nid, label: l.label });
    return textTokenOf({ kind: l.kind, nid: l.nid });
}

/** The text a reader's editor holds, from the reader's segments (the server sends it in the text's own field). */
export function editableTextOf(segments: readonly WikiTextSegment[]): string {
    return segments.map((s) => ('link' in s ? editableToken(s.link) : s.text)).join('');
}

/** What a reader outside the org reads a link as. */
export const WIKI_TEXT_OUTSIDER_WORDS: Readonly<Record<string, string>> = Object.freeze({
    page: 'a wiki page', operation: 'an operation', member: 'a member', unit: 'a unit', hull: 'a hull', subject: 'a subject',
    record: 'a record', request: 'a request', course: 'a course', ship: 'a ship', blueprint: 'a blueprint', item: 'an item',
});

/**
 * A text for a reader outside every gate (a Discord channel): each token its kind word alone, so no id, nid, title or
 * words of a link ever leave; a half token too. No I/O: what is a link is not asked, so every token reads the same.
 */
export function textForOutsiders(text: string): string;
export function textForOutsiders(text: string | null | undefined): string | null | undefined;
export function textForOutsiders(text: string | null | undefined): string | null | undefined {
    if (typeof text !== 'string' || !text.includes('[[')) return text;
    const wordOf = (kind: string) => WIKI_TEXT_OUTSIDER_WORDS[kind] ?? 'a link';
    return parseTextTokens(text).map((p) => (isTextToken(p)
        ? wordOf(p.token.kind)
        : p.text.replace(HALF_TOKEN_RE, (run: string, kind: string) => (isWikiLinkKind(kind) ? wordOf(kind) : run)))).join('');
}
