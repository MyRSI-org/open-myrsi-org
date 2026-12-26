import { describe, it, expect } from 'vitest';
import { sanitizeRichHtml } from '../lib/htmlSanitize';

/**
 * The write-boundary rich-HTML sanitizer must drop scripting surfaces while
 * keeping basic formatting. (Render-side DOMPurify remains as a second layer.)
 */
describe('sanitizeRichHtml', () => {
    it('drops <script> and its content', () => {
        const out = sanitizeRichHtml('<p>hi</p><script>alert(1)</script>');
        expect(out).toContain('<p>hi</p>');
        expect(out.toLowerCase()).not.toContain('script');
        expect(out).not.toContain('alert(1)');
    });

    it('strips event-handler attributes and drops non-allowlisted tags (img)', () => {
        const out = sanitizeRichHtml('<p onclick="alert(1)">x</p><img src=x onerror=alert(1)>');
        expect(out).toContain('<p>x</p>');
        expect(out.toLowerCase()).not.toContain('onclick');
        expect(out.toLowerCase()).not.toContain('onerror');
        expect(out.toLowerCase()).not.toContain('<img');
    });

    it('keeps a safe http href but drops javascript: hrefs', () => {
        expect(sanitizeRichHtml('<a href="https://example.com">l</a>')).toContain('href="https://example.com"');
        const bad = sanitizeRichHtml('<a href="javascript:alert(1)">l</a>');
        expect(bad).toContain('<a>');
        expect(bad.toLowerCase()).not.toContain('javascript');
    });

    it('neutralizes a whitespace-obfuscated javascript scheme', () => {
        const out = sanitizeRichHtml('<a href="java\tscript:alert(1)">l</a>');
        expect(out.toLowerCase()).not.toContain('javascript');
        expect(out.toLowerCase()).not.toContain('alert');
    });

    it('drops iframe/style/svg(+handlers) along with their content', () => {
        const out = sanitizeRichHtml('<iframe src="evil"></iframe><style>*{x}</style><svg onload=alert(1)></svg>ok');
        expect(out).toBe('ok');
    });

    it('keeps formatting tags', () => {
        const out = sanitizeRichHtml('<h2>T</h2><p><strong>b</strong> <em>i</em></p><ul><li>x</li></ul>');
        expect(out).toContain('<h2>T</h2>');
        expect(out).toContain('<strong>b</strong>');
        expect(out).toContain('<li>x</li>');
    });

    it('strips style attribute (CSS clickjack/exfil surface)', () => {
        expect(sanitizeRichHtml('<div style="position:fixed;top:0">x</div>')).toBe('<div>x</div>');
    });

    it('removes HTML comments (incl. conditional-comment script tricks)', () => {
        expect(sanitizeRichHtml('a<!-- [if IE]><script>x</script><![endif] -->b')).toBe('ab');
    });

    it('a literal ">" inside an attribute value cannot survive as an active attribute', () => {
        // The tag-walk regex stops at the first ">", so the post-">" remainder becomes
        // inert TEXT — it must NOT reattach as an attribute on the surviving tag.
        const out = sanitizeRichHtml('<p title="a>b" onmouseover=alert(1)>x</p>');
        expect(out).toContain('<p>');                       // surviving tag is attribute-free
        expect(out).not.toMatch(/<p\s+[^>]*onmouseover/i);  // no active onmouseover on a tag
    });

    it('split/nested dangerous tags collapse to inert text (no reassembled <script>)', () => {
        const out = sanitizeRichHtml('<scr<script>ipt>alert(1)</script>ok');
        expect(out.toLowerCase()).not.toContain('<script');
        expect(out).toContain('ok');
    });

    it('non-string -> empty; caps length', () => {
        expect(sanitizeRichHtml(null)).toBe('');
        expect(sanitizeRichHtml(123)).toBe('');
        expect(sanitizeRichHtml('a'.repeat(50), 10).length).toBeLessThanOrEqual(10);
    });
});
