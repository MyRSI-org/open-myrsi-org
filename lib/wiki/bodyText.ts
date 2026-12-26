// A wiki page's own words: its sections, its excerpt and its word count, in the shape public.wiki_write_page takes
// (p_sections, p_excerpt, p_word_count). Pure; safe in the browser.
//
// THE RULE IS 034's (its header, and private.wiki_page_text, which backfilled every v15 page). Change one, change both,
// and re-run the proof. A text block is a node with at least one direct child of type text (whose text is a string).
// Its line is its direct children joined with no separator: a text node's text, a hardBreak as a newline, anything else
// (a link node, an image) nothing; a link node's label is never a word. Any other node's lines are its children's, in
// order. Lines join with a newline, so words never fuse across blocks. A section starts at each top-level heading; the
// lines before the first are section 0 (always present, maybe empty). A heading's text is the first line of its own
// lines (else empty), cut to 200 characters; its id is headingIdFor (attrs.id when it fits the pattern, else h<n>). A
// heading below the top level starts no section. A section's body is its lines joined with a newline, cut to 100,000
// characters (code points). The excerpt is the bodies joined with a newline, every run of space, tab, CR or LF made one
// space, trimmed of spaces, cut to 200 characters and trimmed of trailing spaces. The word count is the runs of
// anything else over every heading and body.

import { headingIdFor } from './linkNode.js';

/** A section's body, in characters (wiki_page_sections_body_check); wiki_write_page holds a page's total to the same. */
export const WIKI_SECTION_TEXT_MAX = 100_000;
/** A page's words in all, in characters (wiki_write_page refuses more). */
export const WIKI_PAGE_TEXT_MAX = 100_000;
/** A heading's words, in characters (wiki_page_sections_heading_check). */
export const WIKI_HEADING_TEXT_MAX = 200;
/** The excerpt, in characters (wiki_pages_excerpt_check). */
export const WIKI_EXCERPT_MAX = 200;

/** One section, snake_case as wiki_write_page's p_sections and wiki_page_sections hold it. Section 0 has no heading. */
export interface WikiSection {
    ord: number;
    heading_id: string | null;
    heading: string | null;
    body_text: string;
}

/** private.wiki_page_text's shape. */
export interface WikiPageText {
    sections: WikiSection[];
    excerpt: string;
    word_count: number;
}

type Obj = Record<string, unknown>;
const isObj = (x: unknown): x is Obj => x !== null && typeof x === 'object' && !Array.isArray(x);
const isText = (k: unknown): k is Obj & { text: string } => isObj(k) && k.type === 'text' && typeof k.text === 'string';

/** A string cut to n characters (code points), as Postgres's left() cuts. */
export const cutChars = (s: string, n: number): string => Array.from(s).slice(0, n).join('');
/** A string's length in characters (code points), as Postgres's char_length() counts. */
export const charCount = (s: string): number => Array.from(s).length;

/** A node's lines (private.wiki_text_lines). */
function textLines(node: unknown): string[] {
    if (!isObj(node) || !Array.isArray(node.content)) return [];
    const kids: unknown[] = node.content;
    if (kids.some(isText)) {
        return [kids.map((k) => (isText(k) ? k.text : isObj(k) && k.type === 'hardBreak' ? '\n' : '')).join('')];
    }
    return kids.flatMap(textLines);
}

/** A document's sections, excerpt and word count (private.wiki_page_text). Anything that is not a doc reads as empty. */
export function pageText(doc: unknown): WikiPageText {
    const top: unknown[] = isObj(doc) && Array.isArray(doc.content) ? doc.content : [];
    const sections: WikiSection[] = [];
    let ord = 0;
    let headingId: string | null = null;
    let heading: string | null = null;
    let lines: string[] = [];
    const flush = (): void => {
        sections.push({ ord, heading_id: headingId, heading, body_text: cutChars(lines.join('\n'), WIKI_SECTION_TEXT_MAX) });
    };
    for (const node of top) {
        if (isObj(node) && node.type === 'heading') {
            flush();
            ord += 1;
            headingId = headingIdFor(node.attrs, ord);
            heading = cutChars(textLines(node)[0] ?? '', WIKI_HEADING_TEXT_MAX);
            lines = [];
        } else {
            lines.push(...textLines(node));
        }
    }
    flush();
    const excerpt = cutChars(
        sections.map((s) => s.body_text).join('\n').replace(/[ \t\n\r]+/g, ' ').replace(/^ +| +$/g, ''),
        WIKI_EXCERPT_MAX,
    ).replace(/ +$/, '');
    const words = sections.flatMap((s) => [s.heading ?? '', s.body_text]).join('\n');
    return { sections, excerpt, word_count: (words.match(/[^ \t\n\r]+/g) ?? []).length };
}

/** A page's words in all, in characters: what wiki_write_page holds to WIKI_PAGE_TEXT_MAX. */
export function pageTextChars(text: WikiPageText): number {
    return text.sections.reduce((n, s) => n + charCount(s.body_text), 0);
}
