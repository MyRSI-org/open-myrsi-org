// @vitest-environment jsdom
import { describe, it, expect } from 'vitest';
import { sanitizeRichHtml } from '../lib/htmlSanitize';
import { DEFAULT_TOS_HTML } from '../components/views/admin/console/publicFace/legalModel';
import { timeBudget } from './helpers/timeBudget';

// =============================================================================
// The terms sanitiser reads its input once, and nothing it drops can bring the two halves of a tag together. Judged in a DOM, as
// the page that shows the terms would: no element off the list, no attribute but a link's own.
// =============================================================================

const ALLOWED = new Set([
    'P', 'BR', 'HR', 'B', 'STRONG', 'I', 'EM', 'U', 'S', 'STRIKE', 'SUB', 'SUP', 'MARK', 'SMALL', 'UL', 'OL', 'LI',
    'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'BLOCKQUOTE', 'PRE', 'CODE', 'SPAN', 'DIV', 'A',
]);
/** What a browser makes of it that the sanitiser promised it would not: an element off the list, an attribute off the list. */
const inert = document.implementation.createHTMLDocument('');
function strangersIn(html: string): string[] {
    const box = inert.createElement('div');
    box.innerHTML = html;
    const out: string[] = [];
    for (const el of Array.from(box.querySelectorAll('*'))) {
        if (!ALLOWED.has(el.tagName)) out.push(el.tagName);
        for (const at of Array.from(el.attributes)) {
            const link = el.tagName === 'A' && (at.name === 'rel' || at.name === 'target' || (at.name === 'href' && /^(https?:\/\/|mailto:|\/|#)/i.test(at.value)));
            if (!link) out.push(`${el.tagName}[${at.name}]`);
        }
    }
    if (inert.createTreeWalker(box, NodeFilter.SHOW_COMMENT).nextNode()) out.push('comment');
    return out;
}
const clean = (raw: string) => {
    const out = sanitizeRichHtml(raw);
    expect(strangersIn(out), raw).toEqual([]);
    // eslint-disable-next-line no-control-regex -- a control character is exactly what must be gone
    expect(out, raw).not.toMatch(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/);
    expect(sanitizeRichHtml(out), raw).toBe(out);
    return out;
};

const seeded = (seed: number) => () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

describe('nothing dropped brings a tag together', () => {
    it('nested, doubled and split shapes', () => {
        for (const raw of [
            '<<x>img src=x onerror=alert(1)>', '<<<x>x>img src=x onerror=alert(1)>', '<<x></x>script>alert(1)<<x>/script>', '<<!-- -->img src=x onerror=alert(1)>',
            '<<!x>img src=x onerror=alert(1)>', '<<?x?>img src=x onerror=alert(1)>', '<<script></script>img src=x onerror=alert(1)>', '<<script>a</script>svg/onload=alert(1)>',
            '<scr<script></script>ipt>alert(1)</script>', '<i<i>mg src=x onerror=alert(1)>', '<\u0001img src=x onerror=alert(1)>', '<\u0000script>alert(1)</script>',
            '<\u007Fa href=javascript:alert(1)>x</a>', '<!-\u0001- --><img src=x onerror=alert(1)>', '<<<<<<<x>img src=x onerror=alert(1)>', '<</x>img src=x onerror=alert(1)>',
        ]) clean(raw);
        expect(clean('<<x>img src=x onerror=alert(1)>')).toBe('&lt;img src=x onerror=alert(1)>');
    });

    it('unclosed shapes open nothing', () => {
        for (const raw of [
            'a<img src=x onerror=alert(1)', 'a<img src=x onerror=alert(1) <b>x</b>', '<a href="x', '<!-- <img src=x onerror=alert(1)>', '<!', '<?', '<? <img src=x onerror=alert(1)>',
            '<script>alert(1)', '<style>*{}', '<svg onload=alert(1)>', '<svg><script>alert(1)', '<', '<<', '</', '</ x>', '<p', 'a <', '<!doctype html', '<![CDATA[ <img src=x onerror=alert(1)> ]]>',
        ]) clean(raw);
    });

    it('a name that only starts as an allowed one is not it', () => {
        for (const raw of ['<a_b onmouseover=alert(1) style=position:fixed>x</a_b>', '<p_ onclick=alert(1)>x', '<p-x onclick=alert(1)>x', '<p:x onclick=alert(1)>x', '<x_y onclick=alert(1)>x']) {
            expect(clean(raw)).toBe('x');
        }
    });

    it('20,000 lines built of the pieces the walk turns on', () => {
        const rand = seeded(37);
        const pieces = [
            '<', '<', '>', '/', '!', '?', '--', '-->', '<!--', '<!', '<?', '?>', '</', '<x>', '<p>', '</p>', '<a href="https://x.test/?a=1&b=2">', '<a href=javascript:alert(1)>', '</a>',
            'img src=x onerror=alert(1)>', 'script>', '<script>', '</script>', '</script >', '<style>', '</style>', '<svg', '<svg onload=alert(1)>', '</svg>', '<iframe src=x>', 'iframe', 'a_b', '<b onclick=x',
            ' ', '\n', '\t', '\u0001', '\u0000', '"', "'", '=', 'x', '&lt;', '&amp;', '&', '<br/>', '<h1', '1', '[CDATA[', ']]>', '<form>', '</form>', '<math>', '<template>', '</template>', '<title>', 'onerror=1',
        ];
        for (let n = 0; n < 20_000; n += 1) {
            const raw = Array.from({ length: 1 + Math.floor(rand() * 12) }, () => pieces[Math.floor(rand() * pieces.length)]).join('');
            const out = sanitizeRichHtml(raw);
            const found = out.includes('<') ? strangersIn(out) : [];
            if (found.length > 0) expect({ raw, out, found }).toEqual({ raw, out, found: [] });
            const again = sanitizeRichHtml(out);
            if (again !== out) expect({ raw, again }).toEqual({ raw, again: out });
        }
    }, timeBudget(60_000));
});

describe('what is legitimate is unchanged', () => {
    it('the template the editor opens with survives as it is', () => {
        expect(sanitizeRichHtml(DEFAULT_TOS_HTML)).toBe(DEFAULT_TOS_HTML.trim());
    });

    it('formatting, entities and signs a document may hold survive byte for byte', () => {
        for (const doc of [
            '<h2>T</h2><p><strong>b</strong> <em>i</em> <u>u</u> <s>s</s> <sub>1</sub><sup>2</sup> <mark>m</mark> <small>x</small></p><hr><blockquote>q</blockquote><pre><code>a &lt; b &amp;&amp; c</code></pre>',
            'a < b and 2 <3, x <= y, 5 > 4, "quotes" & ampersands', '<ul><li>one</li><li>two<br>three</li></ul>', '<p>&nbsp;&copy; 2956 &lt;ORG&gt;</p>', 'I <3 salvage', 'a <',
        ]) expect(clean(doc)).toBe(doc);
    });

    it('attributes off, tags lower case, a safe link kept with its own address', () => {
        expect(clean('<P CLASS="x" style="color:red">a<BR/>b</P>')).toBe('<p>a<br>b</p>');
        expect(clean('<a href="https://x.test/?a=1&amp;b=2" onclick="x()">l</a>')).toBe('<a href="https://x.test/?a=1&amp;b=2" rel="noopener noreferrer nofollow" target="_blank">l</a>');
        expect(clean("<a href='mailto:a@b.test'>l</a>")).toBe('<a href="mailto:a@b.test" rel="noopener noreferrer nofollow" target="_blank">l</a>');
        expect(clean('<a href="https://x.test/?a=1&b=2">l</a>')).toBe('<a href="https://x.test/?a=1&amp;b=2" rel="noopener noreferrer nofollow" target="_blank">l</a>');
    });

    it('a document over its bound is cut between tags, never inside one', () => {
        const out = sanitizeRichHtml('<p>ab</p>'.repeat(10), 23);
        expect(out).toBe('<p>ab</p><p>ab</p><p>ab');
        expect(sanitizeRichHtml('<strong>x</strong>', 12)).toBe('<strong>x');
        expect(sanitizeRichHtml('a'.repeat(50), 10)).toBe('a'.repeat(10));
    });
});

describe('time', () => {
    // The old walk took 0.3 to 0.9 s on these at the bound's 80,000 characters. A bound, never a speed claim.
    it('the largest input is read inside the bound, whatever it is made of', () => {
        for (const piece of ['<', '<<', '<a', '<!', '<!--', '<?', '</', '</script ', '<script', '<script>', '<script><style>', '<s><script></script	', '<svg></svg <svg>', '<svg><math><title>', '<a href="', "<a href=' ", '<a href ', 'href=', '<p ', ' ', '>', '\u0001', '&']) {
            for (const end of ['', '>']) {
                const raw = piece.repeat(Math.ceil(90_000 / piece.length)) + end;
                const started = performance.now();
                for (let n = 0; n < 5; n += 1) sanitizeRichHtml(raw);
                expect(performance.now() - started, JSON.stringify(piece + end)).toBeLessThan(timeBudget(200));
            }
        }
        // The same at the pre-cap's edge, where the closing sign is inside what is read.
        const started = performance.now();
        sanitizeRichHtml(`${'<a '.repeat(26_000)}>`);
        expect(performance.now() - started).toBeLessThan(timeBudget(200));
    }, timeBudget(60_000));
});
