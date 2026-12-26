// Server-side rich-HTML sanitizer for the few fields that legitimately persist
// formatted HTML (currently brandingConfig.termsOfService, authored in a
// contentEditable + document.execCommand editor and later rendered via
// dangerouslySetInnerHTML).
//
// This is the WRITE-BOUNDARY layer. It is an ALLOWLIST: every tag not on the
// formatting allowlist is dropped (its inner text is kept), and ALL attributes
// are stripped except a scheme-validated href on <a>. Dangerous elements
// (script/style/iframe/...) are removed along with their content. The render
// side keeps its own DOMPurify pass as belt-and-suspenders — this stops a stored
// payload at the source so the app never depends on a single client-side call,
// and is consistent with the stripHtml treatment of the other free-text branding
// fields.
//
// ONE PASS, left to right, each character read once. What is dropped is dropped
// as it is read and never read again, so no removal can bring two halves of a
// tag together; what is kept is written, never copied: a `<` reaches the output
// only as a tag built here, as `&lt;`, or before a character that cannot open a
// tag. The output run through again is itself.

// eslint-disable-next-line no-control-regex
const CTRL_RE = /[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g;

// Inline + block formatting tags that are safe to keep (no scripting surface).
const ALLOWED_TAGS = new Set([
    'p', 'br', 'hr',
    'b', 'strong', 'i', 'em', 'u', 's', 'strike', 'sub', 'sup', 'mark', 'small',
    'ul', 'ol', 'li',
    'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
    'blockquote', 'pre', 'code',
    'span', 'div', 'a',
]);

/** Removed with everything up to their closing tag; alone, only the tag. */
const DANGEROUS_TAGS = new Set([
    'script', 'style', 'iframe', 'object', 'embed', 'noscript', 'template', 'svg', 'math', 'form', 'title', 'head',
    'base', 'link', 'meta', 'textarea', 'xml',
]);

/** Pull a scheme-safe, attribute-escaped href out of a raw attribute string, or null. */
function safeHref(attrs: string): string | null {
    const m = attrs.match(/href\s*=\s*("([^"]*)"|'([^']*)'|([^\s"'>]+))/i);
    if (!m) return null;
    const raw = (m[2] ?? m[3] ?? m[4] ?? '').trim();
    // Strip control chars + whitespace an attacker could use to hide a scheme
    // (e.g. a tab or NUL inside "java<sep>script:"), then check the leading scheme.
    const probe = raw.replace(CTRL_RE, '').replace(/\s+/g, '').toLowerCase();
    if (/^(javascript|vbscript|data|file|blob):/i.test(probe)) return null;
    if (!/^(https?:\/\/|mailto:|\/|#)/.test(probe)) return null; // http(s), mailto, relative, anchor only
    // Escape for safe embedding inside a double-quoted attribute. An ampersand already escaped (an editor's innerHTML, a
    // document saved before) is left as it is, or every save would escape it again.
    return raw.replace(/&(?!(?:amp|quot|lt|gt);)/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/**
 * Sanitize rich HTML to a formatting allowlist. Non-strings → ''. Caps length.
 */
export function sanitizeRichHtml(raw: unknown, max = 20_000): string {
    if (typeof raw !== 'string') return '';
    // Pre-cap to bound the work on hostile input, leaving headroom for the tag-stripping to shrink it back under max.
    // Control characters go first: taken out later they would join what stands either side of them.
    const html = raw.slice(0, max * 4).replace(CTRL_RE, '');
    const lastGt = html.lastIndexOf('>');
    /** Where the tag or declaration opened before this closes: past the next '>', or -1 when there is none. */
    const pastGt = (from: number): number => (from > lastGt ? -1 : html.indexOf('>', from) + 1);
    /** The dangerous elements already known to have no closing tag left, so none is looked for twice. */
    const unclosed = new Set<string>();
    const pastClosing = (name: string, from: number): number => {
        if (unclosed.has(name)) return -1;
        const closing = new RegExp('</' + name + '\\s*>', 'gi');
        closing.lastIndex = from;
        if (closing.test(html)) return closing.lastIndex;
        unclosed.add(name);
        return -1;
    };
    let noComment = false;
    let noInstruction = false;

    let out = '';
    let full = false;
    const emitText = (text: string): void => {
        if (full || text === '') return;
        const piece = out === '' ? text.trimStart() : text;
        full = out.length + piece.length > max;
        out += piece.slice(0, max - out.length);
    };
    /** A tag or an entity: whole, or not at all. */
    const emitWhole = (piece: string): void => {
        if (full || out.length + piece.length > max) full = true;
        else out += piece;
    };

    let i = 0;
    while (i < html.length && !full) {
        const open = html.indexOf('<', i);
        if (open === -1) { emitText(html.slice(i)); break; }
        emitText(html.slice(i, open));
        const next = html[open + 1] ?? '';

        // Comments (they can hide conditional-comment and mXSS tricks), then declarations, CDATA and processing instructions.
        if (next === '!') {
            const end = !noComment && html.startsWith('<!--', open) ? html.indexOf('-->', open + 4) : -1;
            if (end !== -1) { i = end + 3; continue; }
            if (html.startsWith('<!--', open)) noComment = true;
            const past = pastGt(open);
            if (past !== -1) { i = past; continue; }
        } else if (next === '?') {
            const end = noInstruction ? -1 : html.indexOf('?>', open + 2);
            if (end !== -1) { i = end + 2; continue; }
            noInstruction = true;
        } else if (next === '/' || /[a-z]/i.test(next)) {
            const closing = next === '/';
            const nameRe = /[a-z][a-z0-9]*/iy;
            nameRe.lastIndex = open + (closing ? 2 : 1);
            const tag = nameRe.exec(html)?.[0].toLowerCase() ?? '';
            if (tag !== '') {
                if (!closing && DANGEROUS_TAGS.has(tag)) {
                    const past = pastClosing(tag, nameRe.lastIndex);
                    if (past !== -1) { i = past; continue; }
                }
                const past = pastGt(open);
                if (past !== -1) {
                    // Drop unless allow-listed and the name ends where the tag's does (a <p_x> is not a <p>); strip ALL
                    // attributes except a validated href on <a>: an allowed tag is written anew, never echoed.
                    if (ALLOWED_TAGS.has(tag) && /[\s/>]/.test(html[nameRe.lastIndex])) {
                        if (closing) emitWhole('</' + tag + '>');
                        else if (tag === 'a') {
                            const href = safeHref(html.slice(nameRe.lastIndex, past - 1));
                            emitWhole(href ? '<a href="' + href + '" rel="noopener noreferrer nofollow" target="_blank">' : '<a>');
                        } else emitWhole('<' + tag + '>');
                    }
                    i = past;
                    continue;
                }
            }
        } else if (next !== '<') {
            // Before a space, a digit or a sign, or at the very end, a '<' cannot open a tag: text as written ("a < b"). It is
            // followed here by that same character, so nothing dropped later can come to stand after it.
            emitWhole('<' + next);
            i = open + 2;
            continue;
        }
        // Anything else that opens nothing (an unclosed tag, "<<"): the sign itself, escaped.
        emitWhole('&lt;');
        i = open + 1;
    }
    return out.trim();
}
