// Pure Tiptap-JSON sanitizer + safe-HTML emitter (#14).
//
// Two responsibilities, both implemented as recursive walks over the JSON
// document the editor produces. NO Tiptap dependency, NO DOM dependency —
// runs equally well in Node and the browser.
//
// 1. sanitizeTiptapJson: drops disallowed nodes/marks, strips javascript:/
//    data: URLs from links and embeds. Defense in depth for save paths so
//    a malicious or buggy client can't store dangerous content.
//
// 2. tiptapJsonToSafeHtml: converts a sanitized doc to HTML. The walker
//    only emits known-safe tags and HTML-escapes every text node, so the
//    output is XSS-safe by construction. Used by the public landing-page
//    blurb render path which mounts the result via dangerouslySetInnerHTML.
//
// Allowlists differ by mode so the same helpers serve both the rich wiki
// surface and the constrained public blurb.

import { sanitizeImageUrl } from './imageUrl.js';
import { EMBED_SANDBOX, isAllowedIframeSrc, normalizeEmbedSrc } from './embedHosts.js';
import { drawnAttr, heldRows, shapedRows, tableFits, tableShaped, TABLE_NOT_ROWS_WORDS, TABLE_TOO_LARGE_WORDS } from './tiptapDrawn.js';
import { WIKI_LINK_NODE, WIKI_READING_NODE, cleanWikiLinkAttrs, cleanWikiReadingAttrs, isValidHeadingId } from './wiki/linkNode.js';

// `wikiPage` is a Wiki page's body; `wiki` stays Government's documents' and the v15 wiki's, unchanged. `lesson`
// is an Academy lesson's body: `minimal` plus the link node and the reading card.
export type TiptapValidatorMode = 'wiki' | 'minimal' | 'blog' | 'wikiPage' | 'lesson';

/**
 * A table over its bounds (lib/tiptapDrawn.ts): a save refuses it in TABLE_TOO_LARGE_WORDS (the default), while a read or an
 * import of a body stored before the bounds holds it inside them, so that body is never lost for its table.
 */
export type TableBound = 'refuse' | 'hold';

// ---------------------------------------------------------------------------
// Allowlists
// ---------------------------------------------------------------------------

interface AllowConfig {
    nodes: Set<string>;
    marks: Set<string>;
    // Mark/node attrs by type → which keys are kept. Anything not listed
    // gets stripped before storage.
    allowedAttrs: Record<string, string[]>;
    // blog: require images to pass the strict raster-image policy (https + raster
    // extension, NO svg) instead of the lenient scheme-only safeUrl. wiki keeps the
    // lenient check so existing extension-less CDN image URLs don't get dropped.
    strictImageUrls?: boolean;
    // This profile's own attribute shapes (`type.key` → a check), consulted beside ATTR_SHAPES; a value that fails is
    // dropped. The `lesson` profile's alone, so no other profile's output moves.
    attrShapes?: Record<string, (value: unknown) => boolean>;
}

// Callout (notice box) variants — fixed enum → fixed CSS class in the emitter, so
// a stored variant can never inject markup. Anything else falls back to 'info'.
const CALLOUT_VARIANTS = new Set(['info', 'success', 'warning', 'danger']);

const WIKI_ALLOW: AllowConfig = {
    nodes: new Set([
        'doc', 'paragraph', 'heading', 'bulletList', 'orderedList', 'listItem',
        'blockquote', 'codeBlock', 'horizontalRule', 'image', 'hardBreak',
        'table', 'tableRow', 'tableCell', 'tableHeader', 'youtube', 'iframe',
        'text',
    ]),
    marks: new Set(['bold', 'italic', 'underline', 'strike', 'code', 'link', 'textAlign']),
    allowedAttrs: {
        heading: ['level', 'textAlign'],
        paragraph: ['textAlign'],
        codeBlock: ['language'],
        image: ['src', 'alt', 'title'],
        link: ['href', 'target', 'rel'],
        youtube: ['src', 'width', 'height'],
        iframe: ['src', 'width', 'height'],
        tableCell: ['colspan', 'rowspan', 'colwidth'],
        tableHeader: ['colspan', 'rowspan', 'colwidth'],
        textAlign: ['align'],
    },
};

const MINIMAL_ALLOW: AllowConfig = {
    nodes: new Set([
        'doc', 'paragraph', 'heading', 'bulletList', 'orderedList', 'listItem',
        'hardBreak', 'text',
    ]),
    marks: new Set(['bold', 'italic', 'link']),
    allowedAttrs: {
        heading: ['level'],
        link: ['href', 'target', 'rel'],
    },
};

// Blog mode = the full wiki surface PLUS callout boxes, with the STRICT image
// policy (uploads land in Storage with raster extensions; no svg). Used for the
// public News post body, which renders via tiptapJsonToSafeHtml (dangerouslySetInnerHTML).
const BLOG_ALLOW: AllowConfig = {
    nodes: new Set([...WIKI_ALLOW.nodes, 'callout']),
    marks: WIKI_ALLOW.marks,
    allowedAttrs: { ...WIKI_ALLOW.allowedAttrs, callout: ['variant'] },
    strictImageUrls: true,
};

// A Wiki page: the wiki surface PLUS the callout, the link node (lib/wiki/linkNode.ts), task lists, collapsible
// sections and heading ids, with wiki's lenient image policy. The `wiki` profile above is untouched, so
// Government's documents never admit a node their editor does not offer.
const WIKI_PAGE_ALLOW: AllowConfig = {
    nodes: new Set([
        ...WIKI_ALLOW.nodes, 'callout', WIKI_LINK_NODE,
        'taskList', 'taskItem', 'details', 'detailsSummary', 'detailsContent',
    ]),
    marks: WIKI_ALLOW.marks,
    allowedAttrs: {
        ...WIKI_ALLOW.allowedAttrs,
        heading: ['level', 'textAlign', 'id'],
        callout: ['variant'],
        taskItem: ['checked'],
        details: ['open'],
    },
};

// An Academy lesson: the lesson's own nodes (minimal's) plus the Wiki's inline link node and the reading card
// (`wikireading`, a top-level block naming one page). Every attribute is held to its shape: a heading's level a whole
// number 1 to 6, the two link nodes rebuilt by lib/wiki/linkNode.ts's rules (a card's kind page only), a link mark's
// href through safeUrl. The `minimal` profile above is untouched (the public blurb keeps it).
const LESSON_ALLOW: AllowConfig = {
    nodes: new Set([...MINIMAL_ALLOW.nodes, WIKI_LINK_NODE, WIKI_READING_NODE]),
    marks: MINIMAL_ALLOW.marks,
    allowedAttrs: MINIMAL_ALLOW.allowedAttrs,
    attrShapes: { 'heading.level': (v) => Number.isInteger(v) && (v as number) >= 1 && (v as number) <= 6 },
};

const ALLOW: Record<TiptapValidatorMode, AllowConfig> = {
    wiki: WIKI_ALLOW, minimal: MINIMAL_ALLOW, blog: BLOG_ALLOW, wikiPage: WIKI_PAGE_ALLOW, lesson: LESSON_ALLOW,
};

/**
 * The node types a profile keeps, read by the editor (components/views/wiki/editor/editorProfile.ts
 * `editorProfileNodes`), so a host's slash menu offers only what its save path's sanitiser keeps. A copy: the
 * allowlist itself is never handed out.
 */
export function tiptapProfileNodes(mode: TiptapValidatorMode): ReadonlySet<string> {
    return new Set(ALLOW[mode].nodes);
}

/** An image address as a profile keeps it: strict (https and a raster file) where it says so, else any safe address. */
const imageSrcUnder = (cfg: AllowConfig, raw: unknown): string | null => (cfg.strictImageUrls ? sanitizeImageUrl(raw) : safeUrl(raw));

/** An image address as this profile's save keeps it, or null when the save would drop it (the editor's prompt asks first). */
export function tiptapImageSrcOf(mode: TiptapValidatorMode, raw: unknown): string | null {
    return imageSrcUnder(ALLOW[mode], raw);
}

// ---------------------------------------------------------------------------
// URL scheme guard
// ---------------------------------------------------------------------------
// Allow http(s) absolute URLs, mailto: (links only), and root-relative paths.
// Reject javascript:, data:, vbscript:, file:, anything else.
// Returns null if the URL is unsafe — callers should drop the surrounding
// node/mark when null is returned.

const SAFE_SCHEMES = new Set(['http:', 'https:', 'mailto:']);

export function safeUrl(raw: unknown, opts: { allowMailto?: boolean } = {}): string | null {
    if (typeof raw !== 'string') return null;
    const trimmed = raw.trim();
    if (!trimmed) return null;
    // Root-relative paths are always safe (and useful for inter-org links)
    if (trimmed.startsWith('/') && !trimmed.startsWith('//')) return trimmed;
    // Try as absolute URL
    try {
        const u = new URL(trimmed);
        if (!SAFE_SCHEMES.has(u.protocol)) return null;
        if (u.protocol === 'mailto:' && !opts.allowMailto) return null;
        return u.href;
    } catch {
        return null;
    }
}

// ---------------------------------------------------------------------------
// Sanitizer
// ---------------------------------------------------------------------------

// The four alignments the editor offers. An alignment is rendered into a style
// attribute (`text-align: <value>`) in every reader's DOM, so any other value is
// dropped here: @tiptap/extension-text-align up to 3.31.3 rendered whatever the
// stored JSON held (`left; background:url(…)` was a read beacon, a fixed overlay
// another). 3.31.4 checks it in the renderer; this keeps it closed for a downgrade
// or any other renderer of stored JSON.
const TEXT_ALIGNMENTS = new Set(['left', 'center', 'right', 'justify']);
const ALIGNMENT_ATTRS = new Set(['textAlign', 'align']);

// Attributes held to their shape in every profile that keeps the key. Only `wikiPage` admits the first three: a heading
// id is rendered into every reader's DOM and is a deep link's target, so only 034's pattern survives; the two switches
// are booleans. A heading's level is a whole number 1 to 6 (the editor is handed it as stored), and an image's alt and
// title are text of at most IMAGE_TEXT_MAX characters; anything else is dropped.
const IMAGE_TEXT_MAX = 500;
const isImageText = (v: unknown): boolean => typeof v === 'string' && v.length <= IMAGE_TEXT_MAX;
const ATTR_SHAPES: Record<string, (value: unknown) => boolean> = {
    'heading.id': isValidHeadingId,
    'taskItem.checked': (v) => typeof v === 'boolean',
    'details.open': (v) => typeof v === 'boolean',
    'heading.level': (v) => Number.isInteger(v) && (v as number) >= 1 && (v as number) <= 6,
    'image.alt': isImageText,
    'image.title': isImageText,
};

function sanitizeAttrs(type: string, attrs: any, cfg: AllowConfig): any | undefined {
    if (!attrs || typeof attrs !== 'object') return undefined;
    const allowed = cfg.allowedAttrs[type];
    if (!allowed) return undefined;
    const out: any = {};
    for (const key of allowed) {
        const value = attrs[key];
        if (value === undefined || value === null) continue;
        if (ALIGNMENT_ATTRS.has(key) && !(typeof value === 'string' && TEXT_ALIGNMENTS.has(value))) continue;
        const shape = ATTR_SHAPES[`${type}.${key}`];
        if (shape && !shape(value)) continue;
        const own = cfg.attrShapes?.[`${type}.${key}`];
        if (own && !own(value)) continue;
        // What reaches a reader's style, class or layout, held to its shape (lib/tiptapDrawn.ts): a size is clamped, anything
        // that is not one is dropped. Holds in every profile that keeps the key.
        const drawn = drawnAttr(type, key, value);
        if (drawn === null) continue;
        out[key] = drawn;
    }
    return Object.keys(out).length > 0 ? out : undefined;
}

function sanitizeMark(mark: any, cfg: AllowConfig): any | null {
    if (!mark || typeof mark !== 'object' || typeof mark.type !== 'string') return null;
    if (!cfg.marks.has(mark.type)) return null;
    const cleanAttrs = sanitizeAttrs(mark.type, mark.attrs, cfg);
    if (mark.type === 'link') {
        const href = safeUrl(cleanAttrs?.href, { allowMailto: true });
        if (!href) return null;
        return { type: 'link', attrs: { href, target: '_blank', rel: 'noopener noreferrer' } };
    }
    return cleanAttrs ? { type: mark.type, attrs: cleanAttrs } : { type: mark.type };
}

/**
 * Structural budget for a single document.
 *
 * Both walkers here are plain recursion over caller-supplied JSON, and every save
 * path that reaches them (wiki pages, news posts, legislation, academy lessons,
 * government structure) is a member- or staff-tier write of a body the client
 * composes. JSON.parse itself is iterative, so a document nested a hundred
 * thousand deep parses fine and then blows the stack inside sanitizeNode — a
 * RangeError thrown from the middle of a walk, out of a handler that expected a
 * validation error. Node count is bounded for the same reason from the other
 * direction: a wide, shallow document is cheap to send and expensive to walk and
 * re-emit as HTML.
 *
 * Sized well above any real document. The deepest legitimate nesting is a table
 * cell inside a list item inside a blockquote inside a callout — single digits —
 * and the largest real wiki page in the codebase's fixtures is a few hundred
 * nodes.
 */
const MAX_TIPTAP_DEPTH = 60;
const MAX_TIPTAP_NODES = 20_000;

/** Mutable per-document budget, so the node cap is a total and not a per-branch one. */
interface WalkBudget { nodes: number }

/**
 * Enforce the depth/node budget WITHOUT sanitising.
 *
 * `updateWikiHomeConfig` (lib/db/system.ts) is the one call site in the tree that
 * walks RAW client Tiptap: it runs normalizeDocMediaForStorage — and so mapImageSrcs,
 * plain unbounded recursion — over `config.welcomeContent` straight off the request
 * body, to compare it against what is stored, BEFORE sanitizeTiptapJson is reached.
 * That comparison deliberately has to happen first (sanitising first would call an
 * untouched legacy document "edited" and re-sanitise content nobody changed, which is
 * the data loss the comparison exists to prevent), so the walk cannot simply be
 * reordered behind the budget — it has to be pre-checked. Without this, any
 * `wiki:edit_page` holder could post a deeply nested document and get a
 * stack-overflow RangeError out of the data layer.
 *
 * Mirrors the sanitiser's tree shape — `content[]` arrays only, no marks or attrs —
 * and throws the SAME two messages, so a caller cannot tell which of the two enforced
 * it.
 *
 * Written ITERATIVELY, with an explicit stack. Be precise about what that buys: NOT
 * protection against a stack overflow while measuring, because the depth cap fires at
 * 61 frames and a recursive version would too. It buys independence from the cap —
 * if MAX_TIPTAP_DEPTH is ever raised (to 5000, say, for a generated document), this
 * function keeps working and a recursive one would start failing with a RangeError
 * instead of the intended message. The cost is nil, so it is worth having; a test
 * cannot distinguish the two at today's cap, and one that claims to would be lying.
 *
 * THE COUNTER FIRES ON ENQUEUE, NOT ON POP, and that placement is the whole reason
 * this function is cheap on the WIDE axis it was written to bound. Counting on pop
 * meant every child of the root — 3.3 million of them in a 10 MB document of `{}`
 * siblings — was wrapped in a `{node, depth}` frame and pushed BEFORE the 20,001st pop
 * could throw. Measured: +216 MB of walker stack against +27 MB for the recursive
 * sanitiser it front-runs, i.e. the guard against "wide, shallow documents are
 * expensive to walk" was itself the most expensive walk in the request. Bounding the
 * push makes the working set proportional to the CAP rather than to the document.
 *
 * One deliberate consequence: a non-object element inside `content[]` now counts
 * toward the budget (it is counted as it is enqueued, and discarded on pop). That is
 * a hair stricter than before against a cap sized 20,000 for documents that are a few
 * hundred nodes, and it is what keeps the count and the stack the same size.
 */
export function assertTiptapWalkBudget(doc: unknown): void {
    if (!doc || typeof doc !== 'object') return;
    let nodes = 1; // the root, already on the stack
    const stack: Array<{ node: any; depth: number }> = [{ node: doc, depth: 0 }];
    while (stack.length) {
        const { node, depth } = stack.pop()!;
        if (!node || typeof node !== 'object') continue;
        if (depth > MAX_TIPTAP_DEPTH) {
            throw new Error(`Tiptap document is nested too deeply (max ${MAX_TIPTAP_DEPTH} levels).`);
        }
        const content = (node as { content?: unknown }).content;
        if (Array.isArray(content)) {
            for (const child of content) {
                if (++nodes > MAX_TIPTAP_NODES) {
                    throw new Error(`Tiptap document has too many nodes (max ${MAX_TIPTAP_NODES}).`);
                }
                stack.push({ node: child, depth: depth + 1 });
            }
        }
    }
}

function sanitizeNode(node: any, cfg: AllowConfig, depth: number = 0, budget: WalkBudget = { nodes: 0 }, tables: TableBound = 'refuse'): any | null {
    if (depth > MAX_TIPTAP_DEPTH) {
        throw new Error(`Tiptap document is nested too deeply (max ${MAX_TIPTAP_DEPTH} levels).`);
    }
    if (++budget.nodes > MAX_TIPTAP_NODES) {
        throw new Error(`Tiptap document has too many nodes (max ${MAX_TIPTAP_NODES}).`);
    }
    if (!node || typeof node !== 'object' || typeof node.type !== 'string') return null;
    if (!cfg.nodes.has(node.type)) return null;

    // Images: drop unless the URL passes the configured policy. blog mode requires
    // the strict raster-image check (https + raster ext, no svg); wiki keeps safeUrl.
    if (node.type === 'image') {
        const src = imageSrcUnder(cfg, node.attrs?.src);
        if (!src) return null;
        const cleanAttrs = sanitizeAttrs(node.type, { ...node.attrs, src }, cfg);
        return { type: node.type, attrs: cleanAttrs };
    }

    // Embeds: enforce the iframe HOST allowlist at the write boundary (the editor
    // enforces it too, but a direct save must not be able to store an arbitrary
    // iframe src). Non-allowlisted host or non-https → drop the node.
    if (node.type === 'youtube' || node.type === 'iframe') {
        const raw = typeof node.attrs?.src === 'string' ? node.attrs.src : null;
        // Rewrite a recognised YouTube share link (youtu.be/ID, /watch?v=ID, /shorts/ID)
        // to its canonical embed URL BEFORE the allowlist runs. Without this the
        // sanitiser silently DELETED every youtu.be paste, and the /watch URLs that did
        // survive were framed by the emitter as a blank box YouTube refuses to serve.
        // normalizeEmbedSrc is safe in front of the allowlist because it only ever maps
        // one YouTube URL to another and builds its output from a validated video id —
        // see the security note on it. Anything unrecognised falls through untouched.
        const src = normalizeEmbedSrc(raw) ?? raw;
        if (!isAllowedIframeSrc(src)) return null;
        const cleanAttrs = sanitizeAttrs(node.type, { ...node.attrs, src }, cfg);
        return { type: node.type, attrs: cleanAttrs };
    }

    // The Wiki's link node (wikiPage only): its attributes rebuilt by the link node's own rule; nothing else survives
    // on it (a projection's title or meta never reaches the store). An unknown kind, or a node naming nothing, drops.
    if (node.type === WIKI_LINK_NODE) {
        const attrs = cleanWikiLinkAttrs(node.attrs);
        return attrs ? { type: WIKI_LINK_NODE, attrs } : null;
    }
    // The reading card: a block at the top of the document alone (a child of the doc), naming a page; its attributes
    // rebuilt as a link node's of kind page, no content. Anywhere else, or any other kind, it drops.
    if (node.type === WIKI_READING_NODE) {
        const attrs = depth === 1 ? cleanWikiReadingAttrs(node.attrs) : null;
        return attrs ? { type: WIKI_READING_NODE, attrs } : null;
    }

    // Callout: keep only the enum variant (fixed → fixed class in the emitter), recurse children.
    if (node.type === 'callout') {
        const variant = CALLOUT_VARIANTS.has(node.attrs?.variant) ? node.attrs.variant : 'info';
        const calloutOut: any = { type: 'callout', attrs: { variant } };
        if (Array.isArray(node.content)) {
            const kids = node.content.map((child: any) => sanitizeNode(child, cfg, depth + 1, budget, tables)).filter(Boolean);
            if (kids.length > 0) calloutOut.content = kids;
        }
        return calloutOut;
    }

    const out: any = { type: node.type };
    const attrs = sanitizeAttrs(node.type, node.attrs, cfg);
    if (attrs) out.attrs = attrs;

    // Text nodes carry literal content + marks. We never modify the text
    // string itself — Tiptap renders text nodes as DOM textContent, which
    // is HTML-escaped automatically. No content-level XSS via text nodes.
    if (node.type === 'text') {
        if (typeof node.text !== 'string') return null;
        out.text = node.text;
        if (Array.isArray(node.marks)) {
            const marks = node.marks.map((m: any) => sanitizeMark(m, cfg)).filter(Boolean);
            if (marks.length > 0) out.marks = marks;
        }
        return out;
    }

    if (Array.isArray(node.content)) {
        const cleanChildren = node.content.map((child: any) => sanitizeNode(child, cfg, depth + 1, budget, tables)).filter(Boolean);
        if (cleanChildren.length > 0) out.content = cleanChildren;
    }
    // A table the editor could not map (lib/tiptapDrawn.ts): a save refuses it in words, so no page is saved that cannot be
    // opened again; a read or an import holds it inside the bounds (TableBound).
    // A table holding anything but rows, or a row anything but cells, the editor cannot map either: a save refuses it in words, a
    // read or an import drops the stray child and draws the rest.
    if (out.type === 'table' && Array.isArray(out.content) && !tableShaped(out.content)) {
        if (tables === 'refuse') throw new Error(TABLE_NOT_ROWS_WORDS);
        out.content = shapedRows(out.content);
    }
    if (out.type === 'table' && Array.isArray(out.content) && !tableFits(out.content)) {
        if (tables === 'refuse') throw new Error(TABLE_TOO_LARGE_WORDS);
        out.content = heldRows(out.content);
    }
    return out;
}

export function sanitizeTiptapJson(raw: unknown, mode: TiptapValidatorMode, tables: TableBound = 'refuse'): any {
    const cfg = ALLOW[mode];
    if (!raw || typeof raw !== 'object') {
        // Allow callers to pass an empty object/null — return empty doc.
        return { type: 'doc', content: [] };
    }
    const root = raw as any;
    if (root.type !== 'doc') {
        throw new Error(`Tiptap document must have type 'doc' (got '${root.type}')`);
    }
    // Measure before building. sanitizeNode enforces the same budget as it recurses,
    // but it recurses — so on a document deep enough to matter it can exhaust the
    // stack before its own depth counter fires. This pass is iterative and cannot.
    // After the type check, so the "must have type 'doc'" message still wins.
    assertTiptapWalkBudget(root);
    const cleaned = sanitizeNode(root, cfg, 0, { nodes: 0 }, tables);
    return cleaned || { type: 'doc', content: [] };
}

// ---------------------------------------------------------------------------
// JSON → safe HTML
// ---------------------------------------------------------------------------

const HTML_ESCAPE: Record<string, string> = {
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
};

function escapeHtml(s: string): string {
    return s.replace(/[&<>"']/g, (c) => HTML_ESCAPE[c]);
}

function escapeAttr(s: string): string {
    // Same set as escapeHtml — sufficient for double-quoted attrs which the
    // emitter uses exclusively below.
    return escapeHtml(s);
}

// Marks → opening + closing tag pair. Order matters for nesting: outer
// marks are emitted first, inner marks last.
const MARK_TAGS: Record<string, [string, string] | ((attrs: any) => [string, string])> = {
    bold: ['<strong>', '</strong>'],
    italic: ['<em>', '</em>'],
    underline: ['<u>', '</u>'],
    strike: ['<s>', '</s>'],
    code: ['<code>', '</code>'],
    link: (attrs: any) => {
        const href = escapeAttr(attrs?.href || '#');
        return [`<a href="${href}" target="_blank" rel="noopener noreferrer">`, '</a>'];
    },
};

function emitMarks(marks: any[]): { open: string; close: string } {
    let open = '';
    let close = '';
    for (const mark of marks) {
        const tag = MARK_TAGS[mark.type];
        if (!tag) continue;
        const [o, c] = typeof tag === 'function' ? tag(mark.attrs) : tag;
        open += o;
        close = c + close; // close in reverse order
    }
    return { open, close };
}

// The alignment and span attributes the emitter writes, each built here: an alignment from TEXT_ALIGNMENTS, a span from the
// save's own bounds (drawnAttr), never the stored value itself. Left and 1 are the defaults and write nothing. A profile that
// does not keep the attribute (`minimal`, `lesson`) never reaches either: its sanitiser has dropped it.
const ALIGNMENT_STYLES: ReadonlyMap<unknown, string> = new Map(
    [...TEXT_ALIGNMENTS].filter((a) => a !== 'left').map((a) => [a, ` style="text-align: ${a}"`]),
);
const alignmentAttr = (node: any): string => ALIGNMENT_STYLES.get(node.attrs?.textAlign) ?? '';
const spanAttrs = (node: any): string => ['colspan', 'rowspan'].map((key) => {
    const span = drawnAttr(node.type, key, node.attrs?.[key]);
    return typeof span === 'number' && span > 1 ? ` ${key}="${span}"` : '';
}).join('');

function emitNode(node: any): string {
    if (!node) return '';
    if (node.type === 'text') {
        const text = escapeHtml(typeof node.text === 'string' ? node.text : '');
        if (Array.isArray(node.marks) && node.marks.length > 0) {
            const { open, close } = emitMarks(node.marks);
            return `${open}${text}${close}`;
        }
        return text;
    }

    const inner = Array.isArray(node.content) ? node.content.map(emitNode).join('') : '';

    switch (node.type) {
        case 'doc': return inner;
        case 'paragraph': return `<p${alignmentAttr(node)}>${inner}</p>`;
        case 'heading': {
            const level = Math.min(Math.max(parseInt(node.attrs?.level) || 2, 1), 6);
            return `<h${level}${alignmentAttr(node)}>${inner}</h${level}>`;
        }
        case 'bulletList': return `<ul>${inner}</ul>`;
        case 'orderedList': return `<ol>${inner}</ol>`;
        case 'listItem': return `<li>${inner}</li>`;
        case 'blockquote': return `<blockquote>${inner}</blockquote>`;
        case 'codeBlock': return `<pre><code>${inner}</code></pre>`;
        case 'horizontalRule': return '<hr>';
        case 'hardBreak': return '<br>';
        case 'image': {
            const src = escapeAttr(node.attrs?.src || '');
            const alt = escapeAttr(node.attrs?.alt || '');
            return `<img src="${src}" alt="${alt}">`;
        }
        case 'table': return `<table>${inner}</table>`;
        case 'tableRow': return `<tr>${inner}</tr>`;
        case 'tableCell': return `<td${spanAttrs(node)}>${inner}</td>`;
        case 'tableHeader': return `<th${spanAttrs(node)}>${inner}</th>`;
        case 'callout': {
            // Variant is from a fixed enum (clamped in the sanitizer); re-clamp here
            // so the class is never attacker-derived.
            const variant = CALLOUT_VARIANTS.has(node.attrs?.variant) ? node.attrs.variant : 'info';
            return `<div class="callout callout-${variant}">${inner}</div>`;
        }
        case 'youtube':
        case 'iframe': {
            // Re-check the host allowlist in the emitter (defense in depth — never
            // trust that the stored doc was sanitized) before emitting an iframe.
            const src = node.attrs?.src;
            if (!isAllowedIframeSrc(src)) return '';
            return `<div class="embed"><iframe src="${escapeAttr(src)}" sandbox="${EMBED_SANDBOX}" allowfullscreen loading="lazy" referrerpolicy="no-referrer"></iframe></div>`;
        }
        default:
            // Unknown node — emit children only (fail open: keep content,
            // strip wrapper). Sanitizer should have already dropped these.
            return inner;
    }
}

export function tiptapJsonToSafeHtml(doc: any, mode: TiptapValidatorMode, tables: TableBound = 'refuse'): string {
    // Re-sanitize defensively in case the caller passed unsanitized input.
    const cleaned = sanitizeTiptapJson(doc, mode, tables);
    return emitNode(cleaned);
}

/**
 * The same, for READ paths, returning '' instead of throwing.
 *
 * The budget above is a WRITE-time control, but every read path re-sanitises
 * defensively — so adding it turned an oversize STORED document (one written before
 * the caps existed) from a rendering problem into a read failure, and the blast radius
 * is bigger than the document.
 *
 *   * listPublishedRoadmap catches and returns [] — one bad item empties the ENTIRE
 *     published roadmap;
 *   * getPublicPageData has no local catch, so the org's whole public page fails, not
 *     just its About card;
 *   * the SSR meta injector's outer catch redirects to /index.html, so the tenant
 *     loses every injected meta tag — the entire point of that path.
 *
 * A refusal at read time should cost the reader that one piece of content, never the
 * page around it. Writes keep throwing: tiptapJsonToSafeHtml's contract is unchanged
 * and refusing an oversize document at the point somebody submits it is right.
 *
 * A table over its bounds is no refusal here: the read holds it inside them (TableBound), so a body stored before the
 * bounds still draws whole around it.
 */
export function tiptapJsonToSafeHtmlForRead(
    doc: any,
    mode: TiptapValidatorMode,
    onRefused?: (err: unknown) => void,
): string {
    try {
        return tiptapJsonToSafeHtml(doc, mode, 'hold');
    } catch (err) {
        onRefused?.(err);
        return '';
    }
}

// ---------------------------------------------------------------------------
// Convenience: detect whether a string is Tiptap JSON or legacy plain text
// ---------------------------------------------------------------------------
// Used by render paths that need to handle both shapes during the migration
// window (e.g. public blurb: existing rows are plain text, new saves are JSON).

export function tryParseTiptapJson(value: unknown): any | null {
    if (typeof value !== 'string') return null;
    const trimmed = value.trim();
    if (!trimmed.startsWith('{')) return null;
    try {
        const parsed = JSON.parse(trimmed);
        if (parsed && typeof parsed === 'object' && parsed.type === 'doc') return parsed;
    } catch {
        // not JSON
    }
    return null;
}

// ---------------------------------------------------------------------------
// Empty-doc detection
// ---------------------------------------------------------------------------
// A freshly cleared editor saves `{type:'doc',content:[{type:'paragraph'}]}`
// — structurally a valid doc but visually nothing. Render paths that
// conditionally show a wrapper card (e.g. the public blurb) need to treat
// these as absent so they don't emit an empty `<p></p>` inside an "About"
// shell. Returns true if the doc has no text with non-whitespace content
// AND no visually-significant atomic nodes.

const VISIBLE_ATOMIC_NODES = new Set(['image', 'youtube', 'iframe', 'horizontalRule']);

function nodeHasContent(node: any): boolean {
    if (!node || typeof node !== 'object') return false;
    if (node.type === 'text') {
        return typeof node.text === 'string' && node.text.trim().length > 0;
    }
    if (VISIBLE_ATOMIC_NODES.has(node.type)) return true;
    if (Array.isArray(node.content)) {
        return node.content.some(nodeHasContent);
    }
    return false;
}

export function isEmptyTiptapDoc(doc: unknown): boolean {
    if (!doc || typeof doc !== 'object') return true;
    return !nodeHasContent(doc);
}

// ---------------------------------------------------------------------------
// Image src extraction (for native-upload orphan cleanup + GC)
// ---------------------------------------------------------------------------
// Recursively collect every image node's `src` from a (already-sanitised) Tiptap
// JSON doc. Used by the body-diff cleanup on wiki/government/news updates (old srcs
// − new srcs → removeOrgMedia) and by the org-media GC sweep's referenced-key set.
// Deduped + order-independent; pure (never mutates the doc). Walks `content[]` only,
// mirroring the sanitizer's tree shape — marks/attrs never carry nested image nodes.

export function collectImageSrcs(node: unknown, out: Set<string> = new Set<string>()): Set<string> {
    if (!node || typeof node !== 'object') return out;
    const n = node as { type?: unknown; attrs?: { src?: unknown } | null; content?: unknown };
    if (n.type === 'image' && typeof n.attrs?.src === 'string' && n.attrs.src) {
        out.add(n.attrs.src);
    }
    if (Array.isArray(n.content)) {
        for (const child of n.content) collectImageSrcs(child, out);
    }
    return out;
}

/**
 * Rebuild a Tiptap doc, replacing every image node's `src` with fn(src). If fn returns
 * a falsy value the image node is DROPPED. Pure — returns a new tree, input untouched.
 * Drives the private-media save-normalise (signed URL → key) and read-sign (key →
 * signed URL) transforms; walks `content[]` only, matching the sanitiser's tree shape.
 */
export function mapImageSrcs(node: unknown, fn: (src: string) => string | null): any {
    if (!node || typeof node !== 'object') return node;
    const n = node as { type?: unknown; attrs?: { src?: unknown } | null; content?: unknown };
    if (n.type === 'image') {
        const src = typeof n.attrs?.src === 'string' ? n.attrs.src : '';
        const mapped = src ? fn(src) : null;
        if (!mapped) return null;
        return { ...n, attrs: { ...n.attrs, src: mapped } };
    }
    if (Array.isArray(n.content)) {
        return { ...n, content: n.content.map(c => mapImageSrcs(c, fn)).filter(c => c !== null) };
    }
    return n;
}
