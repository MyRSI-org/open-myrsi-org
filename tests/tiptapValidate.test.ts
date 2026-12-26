import { describe, it, expect } from 'vitest';
import { sanitizeTiptapJson, tiptapJsonToSafeHtml, safeUrl, tryParseTiptapJson, isEmptyTiptapDoc } from '../lib/tiptapValidate';

// #14: lock the sanitizer + safe-HTML emitter contract. Any regression here
// reopens an XSS surface on the public landing-page blurb (anonymous render
// path) so the assertions are intentionally exhaustive on attack vectors.

describe('safeUrl', () => {
    it('accepts http(s) absolute URLs', () => {
        expect(safeUrl('https://example.com/foo')).toMatch(/^https:\/\/example.com\/foo/);
        expect(safeUrl('http://example.com')).toMatch(/^http:\/\//);
    });
    it('accepts root-relative paths', () => {
        expect(safeUrl('/wiki/page')).toBe('/wiki/page');
    });
    it('accepts mailto: only when allowed', () => {
        expect(safeUrl('mailto:x@y.com')).toBeNull();
        expect(safeUrl('mailto:x@y.com', { allowMailto: true })).toBe('mailto:x@y.com');
    });
    it('rejects javascript:, data:, vbscript:, file:', () => {
        expect(safeUrl('javascript:alert(1)')).toBeNull();
        expect(safeUrl('JavaScript:alert(1)')).toBeNull();
        expect(safeUrl('data:text/html,<script>alert(1)</script>')).toBeNull();
        expect(safeUrl('vbscript:msgbox')).toBeNull();
        expect(safeUrl('file:///etc/passwd')).toBeNull();
    });
    it('rejects protocol-relative URLs', () => {
        expect(safeUrl('//evil.com')).toBeNull();
    });
    it('rejects empty / non-string', () => {
        expect(safeUrl('')).toBeNull();
        expect(safeUrl('   ')).toBeNull();
        expect(safeUrl(null)).toBeNull();
        expect(safeUrl(undefined)).toBeNull();
        expect(safeUrl(42)).toBeNull();
    });
});

describe('sanitizeTiptapJson — blog mode (News post body, public render)', () => {
    const doc = (content: any[]) => ({ type: 'doc', content });

    it('callout: keeps ONLY the enum variant, strips style/onclick/class, recurses content', () => {
        const clean = sanitizeTiptapJson(doc([
            { type: 'callout', attrs: { variant: 'success', style: 'x', onclick: 'y', class: 'z' }, content: [
                { type: 'paragraph', content: [{ type: 'text', text: 'hi' }] },
            ] },
        ]), 'blog');
        expect(clean.content[0].type).toBe('callout');
        expect(clean.content[0].attrs).toEqual({ variant: 'success' });
        expect(clean.content[0].content[0].type).toBe('paragraph');
    });

    it('callout: out-of-enum variant falls back to info; emitter uses a FIXED class (no injection)', () => {
        const d = doc([{ type: 'callout', attrs: { variant: 'evil"><script>alert(1)</script>' }, content: [] }]);
        expect(sanitizeTiptapJson(d, 'blog').content[0].attrs.variant).toBe('info');
        const html = tiptapJsonToSafeHtml(d, 'blog');
        expect(html).toContain('class="callout callout-info"');
        expect(html).not.toContain('<script>');
    });

    it('embed: keeps an allowlisted-host iframe and emits a sandboxed <iframe>', () => {
        const d = doc([{ type: 'iframe', attrs: { src: 'https://www.youtube.com/embed/abc' } }]);
        expect(sanitizeTiptapJson(d, 'blog').content[0].type).toBe('iframe');
        const html = tiptapJsonToSafeHtml(d, 'blog');
        expect(html).toContain('<iframe src="https://www.youtube.com/embed/abc"');
        expect(html).toContain('sandbox=');
    });

    it('embed: DROPS a non-allowlisted iframe host (and substring/suffix tricks)', () => {
        for (const src of [
            'https://evil.example/x',
            'https://www.youtube.com.evil.example/x',
            'https://evil.example/?x=www.youtube.com',
            'http://www.youtube.com/embed/abc', // non-https
        ]) {
            const d = doc([{ type: 'iframe', attrs: { src } }]);
            expect(sanitizeTiptapJson(d, 'blog').content || [], `should drop ${src}`).toEqual([]);
            expect(tiptapJsonToSafeHtml(d, 'blog')).toBe('');
        }
    });

    it('image: STRICT policy — drops svg/http/data:, keeps https raster', () => {
        for (const bad of ['https://x.com/a.svg', 'http://x.com/a.png', 'data:image/png;base64,AAAA', 'https://x.com/nope']) {
            expect(sanitizeTiptapJson(doc([{ type: 'image', attrs: { src: bad } }]), 'blog').content || [], bad).toEqual([]);
        }
        const ok = sanitizeTiptapJson(doc([{ type: 'image', attrs: { src: 'https://cdn.example/a.png', alt: 'hi' } }]), 'blog');
        expect(ok.content[0].type).toBe('image');
        expect(ok.content[0].attrs.src).toBe('https://cdn.example/a.png');
    });

    it('drops a script node and a javascript: link mark', () => {
        const d = doc([
            { type: 'script', content: [{ type: 'text', text: 'alert(1)' }] },
            { type: 'paragraph', content: [{ type: 'text', text: 'ok', marks: [{ type: 'link', attrs: { href: 'javascript:alert(1)' } }] }] },
        ]);
        const clean = sanitizeTiptapJson(d, 'blog');
        expect(clean.content.find((n: any) => n.type === 'script')).toBeUndefined();
        const p = clean.content.find((n: any) => n.type === 'paragraph');
        expect(p.content[0].marks).toBeUndefined();
        const html = tiptapJsonToSafeHtml(d, 'blog');
        expect(html).not.toContain('javascript:');
        expect(html.toLowerCase()).not.toContain('<script');
    });

    it('emitter escapes text content', () => {
        const html = tiptapJsonToSafeHtml(doc([{ type: 'paragraph', content: [{ type: 'text', text: '<img src=x onerror=alert(1)>' }] }]), 'blog');
        expect(html).toContain('&lt;img');
        expect(html).not.toContain('<img');
    });
});

describe('sanitizeTiptapJson — wiki mode', () => {
    it('keeps allowed nodes and marks', () => {
        const input = {
            type: 'doc',
            content: [
                {
                    type: 'paragraph',
                    content: [
                        { type: 'text', text: 'hello ' },
                        { type: 'text', text: 'world', marks: [{ type: 'bold' }] },
                    ],
                },
            ],
        };
        const out = sanitizeTiptapJson(input, 'wiki');
        expect(out.type).toBe('doc');
        expect(out.content[0].type).toBe('paragraph');
        expect(out.content[0].content[1].marks[0].type).toBe('bold');
    });

    it('drops disallowed node types', () => {
        const input = {
            type: 'doc',
            content: [
                { type: 'paragraph', content: [{ type: 'text', text: 'kept' }] },
                { type: 'evilNode', content: [{ type: 'text', text: 'gone' }] },
            ],
        };
        const out = sanitizeTiptapJson(input, 'wiki');
        expect(out.content).toHaveLength(1);
        expect(out.content[0].content[0].text).toBe('kept');
    });

    it('drops link marks with javascript: href', () => {
        const input = {
            type: 'doc',
            content: [{
                type: 'paragraph',
                content: [{
                    type: 'text',
                    text: 'click',
                    marks: [{ type: 'link', attrs: { href: 'javascript:alert(1)' } }],
                }],
            }],
        };
        const out = sanitizeTiptapJson(input, 'wiki');
        // Mark gone, text preserved
        expect(out.content[0].content[0].text).toBe('click');
        expect(out.content[0].content[0].marks).toBeUndefined();
    });

    it('drops image nodes with data: src', () => {
        const input = {
            type: 'doc',
            content: [
                { type: 'image', attrs: { src: 'data:image/svg+xml,<svg onload=alert(1)>' } },
                { type: 'image', attrs: { src: 'https://example.com/ok.png' } },
            ],
        };
        const out = sanitizeTiptapJson(input, 'wiki');
        expect(out.content).toHaveLength(1);
        expect(out.content[0].attrs.src).toMatch(/^https:/);
    });

    it('preserves the literal text of script-looking strings — Tiptap renders text as DOM textContent, not HTML', () => {
        const input = {
            type: 'doc',
            content: [{
                type: 'paragraph',
                content: [{ type: 'text', text: '<script>alert(1)</script>' }],
            }],
        };
        const out = sanitizeTiptapJson(input, 'wiki');
        // Stored verbatim — the safety guarantee is at the renderer (textContent),
        // not at the storage layer. The HTML emitter test below confirms it's
        // escaped on render.
        expect(out.content[0].content[0].text).toBe('<script>alert(1)</script>');
    });

    it('strips disallowed attrs', () => {
        const input = {
            type: 'doc',
            content: [{
                type: 'image',
                attrs: { src: 'https://example.com/x.png', onerror: 'alert(1)' },
            }],
        };
        const out = sanitizeTiptapJson(input, 'wiki');
        expect(out.content[0].attrs).toEqual({ src: 'https://example.com/x.png' });
        expect(out.content[0].attrs.onerror).toBeUndefined();
    });

    // The stored alignment is rendered into a reader's style attribute
    // (`text-align: <value>`); @tiptap/extension-text-align 3.31.3 did that for ANY value.
    it('keeps the four alignments and drops any other stored value', () => {
        const para = (textAlign: unknown) => ({ type: 'paragraph', attrs: { textAlign }, content: [{ type: 'text', text: 'x' }] });
        const input = {
            type: 'doc',
            content: [
                para('left'), para('center'), para('right'), para('justify'),
                para('left; background:url(https://evil.example/beacon)'),
                para('right;position:fixed;inset:0'),
                para('Center'), para(''), para(7), para(['left']),
                { type: 'heading', attrs: { level: 2, textAlign: 'center;color:red' }, content: [{ type: 'text', text: 'h' }] },
            ],
        };
        const out = sanitizeTiptapJson(input, 'wiki');
        expect(out.content.slice(0, 4).map((n: any) => n.attrs?.textAlign)).toEqual(['left', 'center', 'right', 'justify']);
        for (const node of out.content.slice(4, 10)) expect(node.attrs).toBeUndefined();
        expect(out.content[10].attrs).toEqual({ level: 2 });
        // The same rule holds in blog mode (the public News body shares the allowlist).
        expect(sanitizeTiptapJson({ type: 'doc', content: [para('left;x:y')] }, 'blog').content[0].attrs).toBeUndefined();
    });

    it('throws on non-doc root', () => {
        expect(() => sanitizeTiptapJson({ type: 'paragraph' }, 'wiki')).toThrow(/must have type 'doc'/);
    });

    it('returns empty doc for null/undefined input', () => {
        expect(sanitizeTiptapJson(null, 'wiki')).toEqual({ type: 'doc', content: [] });
        expect(sanitizeTiptapJson(undefined, 'wiki')).toEqual({ type: 'doc', content: [] });
    });
});

describe('sanitizeTiptapJson — minimal mode (public blurb)', () => {
    it('drops table/image/iframe/youtube even though they are valid Tiptap nodes', () => {
        const input = {
            type: 'doc',
            content: [
                { type: 'paragraph', content: [{ type: 'text', text: 'kept' }] },
                { type: 'table', content: [] },
                { type: 'image', attrs: { src: 'https://example.com/x.png' } },
                { type: 'iframe', attrs: { src: 'https://youtube.com/embed/x' } },
                { type: 'youtube', attrs: { src: 'https://youtube.com/embed/x' } },
            ],
        };
        const out = sanitizeTiptapJson(input, 'minimal');
        expect(out.content).toHaveLength(1);
        expect(out.content[0].type).toBe('paragraph');
    });

    it('drops codeBlock + blockquote in minimal mode', () => {
        const input = {
            type: 'doc',
            content: [
                { type: 'codeBlock', content: [{ type: 'text', text: 'x' }] },
                { type: 'blockquote', content: [{ type: 'text', text: 'y' }] },
                { type: 'paragraph', content: [{ type: 'text', text: 'kept' }] },
            ],
        };
        const out = sanitizeTiptapJson(input, 'minimal');
        expect(out.content).toHaveLength(1);
        expect(out.content[0].type).toBe('paragraph');
    });

    it('keeps bold/italic/link marks', () => {
        const input = {
            type: 'doc',
            content: [{
                type: 'paragraph',
                content: [{
                    type: 'text',
                    text: 'click',
                    marks: [
                        { type: 'bold' },
                        { type: 'link', attrs: { href: 'https://example.com' } },
                    ],
                }],
            }],
        };
        const out = sanitizeTiptapJson(input, 'minimal');
        expect(out.content[0].content[0].marks).toHaveLength(2);
    });

    it('drops underline/strike marks in minimal mode', () => {
        const input = {
            type: 'doc',
            content: [{
                type: 'paragraph',
                content: [{
                    type: 'text',
                    text: 'x',
                    marks: [{ type: 'underline' }, { type: 'strike' }, { type: 'bold' }],
                }],
            }],
        };
        const out = sanitizeTiptapJson(input, 'minimal');
        expect(out.content[0].content[0].marks).toEqual([{ type: 'bold' }]);
    });
});

describe('tiptapJsonToSafeHtml — minimal mode', () => {
    it('round-trips a basic doc', () => {
        const doc = {
            type: 'doc',
            content: [
                { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: 'Title' }] },
                { type: 'paragraph', content: [{ type: 'text', text: 'Hello ' }, { type: 'text', text: 'world', marks: [{ type: 'bold' }] }] },
            ],
        };
        const html = tiptapJsonToSafeHtml(doc, 'minimal');
        expect(html).toBe('<h2>Title</h2><p>Hello <strong>world</strong></p>');
    });

    it('HTML-escapes script-looking text', () => {
        const doc = {
            type: 'doc',
            content: [{ type: 'paragraph', content: [{ type: 'text', text: '<script>alert(1)</script>' }] }],
        };
        const html = tiptapJsonToSafeHtml(doc, 'minimal');
        expect(html).toBe('<p>&lt;script&gt;alert(1)&lt;/script&gt;</p>');
        expect(html).not.toContain('<script>');
    });

    it('escapes all dangerous chars including quotes and ampersands', () => {
        const doc = {
            type: 'doc',
            content: [{ type: 'paragraph', content: [{ type: 'text', text: `&"'<>` }] }],
        };
        const html = tiptapJsonToSafeHtml(doc, 'minimal');
        expect(html).toBe('<p>&amp;&quot;&#39;&lt;&gt;</p>');
    });

    it('emits links with safe href and noopener rel', () => {
        const doc = {
            type: 'doc',
            content: [{
                type: 'paragraph',
                content: [{
                    type: 'text',
                    text: 'click',
                    marks: [{ type: 'link', attrs: { href: 'https://example.com' } }],
                }],
            }],
        };
        const html = tiptapJsonToSafeHtml(doc, 'minimal');
        expect(html).toContain('href="https://example.com/"');
        expect(html).toContain('rel="noopener noreferrer"');
        expect(html).toContain('target="_blank"');
    });

    it('drops javascript: links entirely (text remains)', () => {
        const doc = {
            type: 'doc',
            content: [{
                type: 'paragraph',
                content: [{
                    type: 'text',
                    text: 'evil',
                    marks: [{ type: 'link', attrs: { href: 'javascript:alert(1)' } }],
                }],
            }],
        };
        const html = tiptapJsonToSafeHtml(doc, 'minimal');
        expect(html).toBe('<p>evil</p>');
        expect(html).not.toContain('href');
    });

    it('emits lists correctly', () => {
        const doc = {
            type: 'doc',
            content: [{
                type: 'bulletList',
                content: [
                    { type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'a' }] }] },
                    { type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'b' }] }] },
                ],
            }],
        };
        const html = tiptapJsonToSafeHtml(doc, 'minimal');
        expect(html).toBe('<ul><li><p>a</p></li><li><p>b</p></li></ul>');
    });
});

// the operator step 1: an alignment shows on the public News and Roadmap pages. Only a word of the fixed list reaches the style.
describe('tiptapJsonToSafeHtml: alignment', () => {
    const at = (textAlign: unknown, type = 'paragraph', extra: Record<string, unknown> = {}) => ({ type, attrs: { ...extra, textAlign }, content: [{ type: 'text', text: 'x' }] });
    const blog = (...content: unknown[]) => tiptapJsonToSafeHtml({ type: 'doc', content }, 'blog');

    it('writes centre, right and justify on a paragraph and a heading, and nothing for left or none', () => {
        expect(blog(at('center'), at('right'), at('justify'), at('left'), at(null), { type: 'paragraph' })).toBe(
            '<p style="text-align: center">x</p><p style="text-align: right">x</p><p style="text-align: justify">x</p><p>x</p><p>x</p><p></p>');
        expect(blog(at('center', 'heading', { level: 3 }), at('left', 'heading', { level: 1 }))).toBe('<h3 style="text-align: center">x</h3><h1>x</h1>');
    });

    it.each<unknown>([
        'center;color:red', 'center" onclick="x', 'center">', '</p><b>', 'url(x)', 'Center', ' center', 'center ', 'start', 'inherit', '', 0, 1.5, -1, 1e21, true,
        ['center'], [['right']], { toString: 'center' }, {}, 'constructor', '__proto__', 'toString', 'hasOwnProperty',
    ])('writes no alignment for any other value (%j)', (value) => {
        expect(blog(at(value), at(value, 'heading', { level: 2 }))).toBe('<p>x</p><h2>x</h2>');
    });

    it('takes no alignment from a prototype key or from another node', () => {
        const attrs = JSON.parse('{"__proto__":{"textAlign":"center"},"align":"center","style":"text-align:center"}');
        expect(blog({ type: 'paragraph', attrs, content: [{ type: 'text', text: 'x' }] })).toBe('<p>x</p>');
        expect(blog({ type: 'blockquote', attrs: { textAlign: 'center' }, content: [at('right')] })).toBe('<blockquote><p style="text-align: right">x</p></blockquote>');
    });

    // An org's public About and an Academy lesson are drawn in the minimal profile, which keeps no alignment and no table.
    it.each(['minimal', 'lesson'] as const)('%s comes out exactly as before, alignment and spans in the stored document or not', (mode) => {
        const doc = (aligned: boolean) => ({
            type: 'doc',
            content: [
                { type: 'heading', attrs: { level: 2, ...(aligned ? { textAlign: 'center' } : {}) }, content: [{ type: 'text', text: 'About us' }] },
                { type: 'paragraph', ...(aligned ? { attrs: { textAlign: 'right' } } : {}), content: [{ type: 'text', text: 'We ' }, { type: 'text', text: 'haul', marks: [{ type: 'bold' }] }, { type: 'hardBreak' }] },
                { type: 'bulletList', content: [{ type: 'listItem', content: [{ type: 'paragraph', ...(aligned ? { attrs: { textAlign: 'justify' } } : {}), content: [{ type: 'text', text: 'Cargo' }] }] }] },
                { type: 'orderedList', content: [{ type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Join', marks: [{ type: 'italic' }, { type: 'link', attrs: { href: 'https://example.com/a?b=1&c=2' } }] }] }] }] },
                ...(aligned ? [{ type: 'table', content: [{ type: 'tableRow', content: [{ type: 'tableCell', attrs: { colspan: 2 }, content: [at('center')] }] }] }] : []),
            ],
        });
        const before = '<h2>About us</h2><p>We <strong>haul</strong><br></p><ul><li><p>Cargo</p></li></ul>'
            + '<ol><li><p><em><a href="https://example.com/a?b=1&amp;c=2" target="_blank" rel="noopener noreferrer">Join</a></em></p></li></ol>';
        expect(tiptapJsonToSafeHtml(doc(false), mode)).toBe(before);
        expect(tiptapJsonToSafeHtml(doc(true), mode)).toBe(before);
    });
});

describe('isEmptyTiptapDoc', () => {
    it('treats a freshly cleared editor (single empty paragraph) as empty', () => {
        expect(isEmptyTiptapDoc({ type: 'doc', content: [{ type: 'paragraph' }] })).toBe(true);
    });
    it('treats an empty content array as empty', () => {
        expect(isEmptyTiptapDoc({ type: 'doc', content: [] })).toBe(true);
    });
    it('treats a paragraph with empty content array as empty', () => {
        expect(isEmptyTiptapDoc({ type: 'doc', content: [{ type: 'paragraph', content: [] }] })).toBe(true);
    });
    it('treats whitespace-only text as empty', () => {
        expect(isEmptyTiptapDoc({
            type: 'doc',
            content: [{ type: 'paragraph', content: [{ type: 'text', text: '   ' }] }],
        })).toBe(true);
    });
    it('treats a doc with real text as non-empty', () => {
        expect(isEmptyTiptapDoc({
            type: 'doc',
            content: [{ type: 'paragraph', content: [{ type: 'text', text: 'hi' }] }],
        })).toBe(false);
    });
    it('treats a doc with only an image as non-empty', () => {
        expect(isEmptyTiptapDoc({
            type: 'doc',
            content: [{ type: 'image', attrs: { src: 'https://example.com/x.png' } }],
        })).toBe(false);
    });
    it('treats a doc with only a horizontal rule as non-empty', () => {
        expect(isEmptyTiptapDoc({
            type: 'doc',
            content: [{ type: 'horizontalRule' }],
        })).toBe(false);
    });
    it('treats null/undefined/non-object as empty', () => {
        expect(isEmptyTiptapDoc(null)).toBe(true);
        expect(isEmptyTiptapDoc(undefined)).toBe(true);
        expect(isEmptyTiptapDoc('')).toBe(true);
    });
});

describe('tryParseTiptapJson', () => {
    it('returns parsed doc for valid Tiptap JSON', () => {
        const json = JSON.stringify({ type: 'doc', content: [] });
        expect(tryParseTiptapJson(json)).toEqual({ type: 'doc', content: [] });
    });
    it('returns null for plain text (legacy blurb)', () => {
        expect(tryParseTiptapJson('Hello, world!')).toBeNull();
    });
    it('returns null for malformed JSON', () => {
        expect(tryParseTiptapJson('{ not json')).toBeNull();
    });
    it('returns null for JSON without type=doc', () => {
        expect(tryParseTiptapJson(JSON.stringify({ type: 'paragraph' }))).toBeNull();
    });
    it('returns null for non-string', () => {
        expect(tryParseTiptapJson(null)).toBeNull();
        expect(tryParseTiptapJson(123)).toBeNull();
    });
});
