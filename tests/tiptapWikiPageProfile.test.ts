// lib/tiptapValidate.ts: the `wikiPage` profile, a Wiki page's body. It admits the callout, the link node, task
// lists, collapsible sections and heading ids; the `wiki` profile (Government's documents, the v15 wiki) is
// unchanged byte for byte: its output on the corpus below is frozen from the sanitiser as it stood at 15a32fcd, and
// so is the safe HTML it emits.
import { describe, it, expect } from 'vitest';
import { sanitizeTiptapJson, tiptapJsonToSafeHtml } from '../lib/tiptapValidate';

const PAGE = 'c0000000-0000-4000-8000-000000000001';
type N = Record<string, unknown>;
const t = (text: string, marks?: unknown[]): N => (marks ? { type: 'text', text, marks } : { type: 'text', text });
const para = (...content: unknown[]): N => ({ type: 'paragraph', content });

/** Every node any profile admits, the new ones, and the attributes a hostile client would try. */
const CORPUS: N = {
    type: 'doc',
    content: [
        { type: 'heading', attrs: { level: 2, textAlign: 'center', id: 'sec-one' }, content: [t('Title')] },
        { type: 'heading', attrs: { level: 3, id: '9bad' }, content: [t('Bad id')] },
        { type: 'heading', attrs: { level: 3, id: '"><script>' }, content: [t('Hostile id')] },
        { type: 'paragraph', attrs: { textAlign: 'left; background:url(x)' }, content: [
            t('bold', [{ type: 'bold' }]),
            t('evil', [{ type: 'link', attrs: { href: 'javascript:alert(1)' } }]),
            t('good', [{ type: 'link', attrs: { href: 'https://example.org/a', target: '_self', onclick: 'x' } }]),
        ] },
        { type: 'callout', attrs: { variant: 'warning', style: 'x' }, content: [para(t('Careful'))] },
        { type: 'callout', attrs: { variant: 'purple' }, content: [para(t('Odd variant'))] },
        para(t('see '), { type: 'wikilink', attrs: { kind: 'page', id: PAGE.toUpperCase(), nid: 'abcdef01', label: 'Words', title: 'Hidden title', meta: 'x' } }, t(' and '),
            { type: 'wikilink', attrs: { kind: 'warrant', id: '1', nid: 'abcdef02' } }),
        { type: 'taskList', content: [
            { type: 'taskItem', attrs: { checked: true }, content: [para(t('done'))] },
            { type: 'taskItem', attrs: { checked: 'yes', onclick: 'x' }, content: [para(t('not a boolean'))] },
        ] },
        { type: 'details', attrs: { open: true }, content: [
            { type: 'detailsSummary', content: [t('More')] },
            { type: 'detailsContent', content: [para(t('Hidden'))] },
        ] },
        { type: 'details', attrs: { open: 'true' }, content: [{ type: 'detailsSummary', content: [t('Closed')] }] },
        { type: 'image', attrs: { src: 'https://cdn.example.org/x', alt: 'a', onerror: 'x' } },
        { type: 'image', attrs: { src: 'data:image/png;base64,AAAA' } },
        { type: 'youtube', attrs: { src: 'https://youtu.be/dQw4w9WgXcQ', width: 640 } },
        { type: 'iframe', attrs: { src: 'https://evil.example/x' } },
        { type: 'table', content: [{ type: 'tableRow', content: [
            { type: 'tableHeader', attrs: { colspan: 2, style: 'x' }, content: [para(t('H'))] },
            { type: 'tableCell', attrs: { rowspan: 1 }, content: [para(t('C'))] },
        ] }] },
        { type: 'codeBlock', attrs: { language: 'ts' }, content: [t('const a = 1;')] },
        { type: 'blockquote', content: [para(t('q'), { type: 'hardBreak' }, t('r'))] },
        { type: 'bulletList', content: [{ type: 'listItem', content: [para(t('li'))] }] },
        { type: 'horizontalRule' },
        { type: 'script', content: [t('alert(1)')] },
    ],
};

// Frozen from lib/tiptapValidate.ts at 15a32fcd (before the `wikiPage` profile existed).
const WIKI_FROZEN = '{"type":"doc","content":[{"type":"heading","attrs":{"level":2,"textAlign":"center"},"content":[{"type":"text","text":"Title"}]},{"type":"heading","attrs":{"level":3},"content":[{"type":"text","text":"Bad id"}]},{"type":"heading","attrs":{"level":3},"content":[{"type":"text","text":"Hostile id"}]},{"type":"paragraph","content":[{"type":"text","text":"bold","marks":[{"type":"bold"}]},{"type":"text","text":"evil"},{"type":"text","text":"good","marks":[{"type":"link","attrs":{"href":"https://example.org/a","target":"_blank","rel":"noopener noreferrer"}}]}]},{"type":"paragraph","content":[{"type":"text","text":"see "},{"type":"text","text":" and "}]},{"type":"image","attrs":{"src":"https://cdn.example.org/x","alt":"a"}},{"type":"youtube","attrs":{"src":"https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ","width":640}},{"type":"table","content":[{"type":"tableRow","content":[{"type":"tableHeader","attrs":{"colspan":2},"content":[{"type":"paragraph","content":[{"type":"text","text":"H"}]}]},{"type":"tableCell","attrs":{"rowspan":1},"content":[{"type":"paragraph","content":[{"type":"text","text":"C"}]}]}]}]},{"type":"codeBlock","attrs":{"language":"ts"},"content":[{"type":"text","text":"const a = 1;"}]},{"type":"blockquote","content":[{"type":"paragraph","content":[{"type":"text","text":"q"},{"type":"hardBreak"},{"type":"text","text":"r"}]}]},{"type":"bulletList","content":[{"type":"listItem","content":[{"type":"paragraph","content":[{"type":"text","text":"li"}]}]}]},{"type":"horizontalRule"}]}';
// The embed's frame lost allow-popups and sends no referrer since 16.0.6; the rest is the 15a32fcd bytes.
const WIKI_HTML_FROZEN = '<h2>Title</h2><h3>Bad id</h3><h3>Hostile id</h3><p><strong>bold</strong>evil<a href="https://example.org/a" target="_blank" rel="noopener noreferrer">good</a></p><p>see  and </p><img src="https://cdn.example.org/x" alt="a"><div class="embed"><iframe src="https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ" sandbox="allow-scripts allow-same-origin allow-presentation" allowfullscreen loading="lazy" referrerpolicy="no-referrer"></iframe></div><table><tr><th><p>H</p></th><td><p>C</p></td></tr></table><pre><code>const a = 1;</code></pre><blockquote><p>q<br>r</p></blockquote><ul><li><p>li</p></li></ul><hr>';
const BLOG_FROZEN = '{"type":"doc","content":[{"type":"heading","attrs":{"level":2,"textAlign":"center"},"content":[{"type":"text","text":"Title"}]},{"type":"heading","attrs":{"level":3},"content":[{"type":"text","text":"Bad id"}]},{"type":"heading","attrs":{"level":3},"content":[{"type":"text","text":"Hostile id"}]},{"type":"paragraph","content":[{"type":"text","text":"bold","marks":[{"type":"bold"}]},{"type":"text","text":"evil"},{"type":"text","text":"good","marks":[{"type":"link","attrs":{"href":"https://example.org/a","target":"_blank","rel":"noopener noreferrer"}}]}]},{"type":"callout","attrs":{"variant":"warning"},"content":[{"type":"paragraph","content":[{"type":"text","text":"Careful"}]}]},{"type":"callout","attrs":{"variant":"info"},"content":[{"type":"paragraph","content":[{"type":"text","text":"Odd variant"}]}]},{"type":"paragraph","content":[{"type":"text","text":"see "},{"type":"text","text":" and "}]},{"type":"youtube","attrs":{"src":"https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ","width":640}},{"type":"table","content":[{"type":"tableRow","content":[{"type":"tableHeader","attrs":{"colspan":2},"content":[{"type":"paragraph","content":[{"type":"text","text":"H"}]}]},{"type":"tableCell","attrs":{"rowspan":1},"content":[{"type":"paragraph","content":[{"type":"text","text":"C"}]}]}]}]},{"type":"codeBlock","attrs":{"language":"ts"},"content":[{"type":"text","text":"const a = 1;"}]},{"type":"blockquote","content":[{"type":"paragraph","content":[{"type":"text","text":"q"},{"type":"hardBreak"},{"type":"text","text":"r"}]}]},{"type":"bulletList","content":[{"type":"listItem","content":[{"type":"paragraph","content":[{"type":"text","text":"li"}]}]}]},{"type":"horizontalRule"}]}';
const MINIMAL_FROZEN = '{"type":"doc","content":[{"type":"heading","attrs":{"level":2},"content":[{"type":"text","text":"Title"}]},{"type":"heading","attrs":{"level":3},"content":[{"type":"text","text":"Bad id"}]},{"type":"heading","attrs":{"level":3},"content":[{"type":"text","text":"Hostile id"}]},{"type":"paragraph","content":[{"type":"text","text":"bold","marks":[{"type":"bold"}]},{"type":"text","text":"evil"},{"type":"text","text":"good","marks":[{"type":"link","attrs":{"href":"https://example.org/a","target":"_blank","rel":"noopener noreferrer"}}]}]},{"type":"paragraph","content":[{"type":"text","text":"see "},{"type":"text","text":" and "}]},{"type":"bulletList","content":[{"type":"listItem","content":[{"type":"paragraph","content":[{"type":"text","text":"li"}]}]}]}]}';

describe('the existing profiles are unchanged, byte for byte', () => {
    it('wiki: the same document out (no callout, link node, task list, collapsible or heading id)', () => {
        expect(JSON.stringify(sanitizeTiptapJson(CORPUS, 'wiki'))).toBe(WIKI_FROZEN);
    });
    // The HTML of a body that keeps an alignment or a span says it since the operator step 1 (no screen draws this profile's HTML).
    it('wiki: the same safe HTML, but for the heading\'s alignment and the header cell\'s span', () => {
        const drawn = WIKI_HTML_FROZEN.replace('<h2>Title', '<h2 style="text-align: center">Title').replace('<th>', '<th colspan="2">');
        expect(tiptapJsonToSafeHtml(CORPUS, 'wiki')).toBe(drawn);
    });
    it('blog and minimal: the same documents out', () => {
        expect(JSON.stringify(sanitizeTiptapJson(CORPUS, 'blog'))).toBe(BLOG_FROZEN);
        expect(JSON.stringify(sanitizeTiptapJson(CORPUS, 'minimal'))).toBe(MINIMAL_FROZEN);
    });
});

describe('wikiPage: the wiki surface plus the callout, the link node, task lists, collapsibles and heading ids', () => {
    const out = sanitizeTiptapJson(CORPUS, 'wikiPage') as { content: N[] };
    const byType = (type: string): N[] => out.content.filter((n) => n.type === type);

    it('a heading keeps an id that fits 034\'s pattern and loses any other', () => {
        expect(byType('heading').map((h) => h.attrs)).toEqual([
            { level: 2, textAlign: 'center', id: 'sec-one' }, { level: 3 }, { level: 3 },
        ]);
    });
    it('the callout keeps its variant (an unknown one reads info) and nothing else', () => {
        expect(byType('callout').map((c) => c.attrs)).toEqual([{ variant: 'warning' }, { variant: 'info' }]);
    });
    it("the link node keeps only its cleaned attributes; an unknown kind drops it; a projection's title never stays", () => {
        const p = out.content.find((n) => JSON.stringify(n).includes('wikilink')) as { content: N[] };
        expect(p.content).toEqual([
            { type: 'text', text: 'see ' },
            { type: 'wikilink', attrs: { kind: 'page', id: PAGE, nid: 'abcdef01', label: 'Words' } },
            { type: 'text', text: ' and ' },
        ]);
    });
    it('a task item keeps a boolean checked and nothing else; a collapsible keeps a boolean open', () => {
        expect(byType('taskList')[0]).toEqual({ type: 'taskList', content: [
            { type: 'taskItem', attrs: { checked: true }, content: [para(t('done'))] },
            { type: 'taskItem', content: [para(t('not a boolean'))] },
        ] });
        expect(byType('details')).toEqual([
            { type: 'details', attrs: { open: true }, content: [
                { type: 'detailsSummary', content: [t('More')] },
                { type: 'detailsContent', content: [para(t('Hidden'))] },
            ] },
            { type: 'details', content: [{ type: 'detailsSummary', content: [t('Closed')] }] },
        ]);
    });
    it("every other node reads exactly as the wiki profile reads it", () => {
        const NEW = new Set(['callout', 'wikilink', 'taskList', 'details', 'heading']);
        // The new nodes, the headings and the paragraph that held the link nodes are asserted above.
        const strip = (d: { content: N[] }): N[] => d.content.filter((n) => !NEW.has(n.type as string) && !JSON.stringify(n).includes('"see "'));
        expect(strip(out)).toEqual(strip(sanitizeTiptapJson(CORPUS, 'wiki')));
        expect(JSON.stringify(out)).not.toMatch(/javascript:|onerror|onclick|script|evil\.example|data:image|background/);
    });
});

// The `lesson` profile, an Academy lesson's body: `minimal`'s nodes plus the inline link node and the reading card
// (`wikireading`, a top-level block naming one page), every attribute held to its shape. `minimal` itself is frozen above;
// no other profile keeps the card.
describe('lesson: the minimal surface plus the link node and the reading card, every attribute clamped', () => {
    const LESSON_CORPUS: N = {
        type: 'doc',
        content: [
            { type: 'heading', attrs: { level: 2, textAlign: 'center', id: 'sec-one' }, content: [t('Fine')] },
            { type: 'heading', attrs: { level: 9 }, content: [t('Level too deep')] },
            { type: 'heading', attrs: { level: '2' }, content: [t('Level as words')] },
            { type: 'wikireading', attrs: { kind: 'page', id: PAGE.toUpperCase(), nid: 'abcdef11', title: 'Hidden title', meta: 'x', minutes: 9, owner: 4 } },
            { type: 'wikireading', attrs: { kind: 'member', id: '4', nid: 'abcdef12' } },
            { type: 'wikireading', attrs: { kind: 'page', id: 'not-a-uuid', nid: 'bad nid' } },
            para(t('see '), { type: 'wikilink', attrs: { kind: 'course', id: PAGE, nid: 'abcdef13', title: 'x' } },
                { type: 'wikireading', attrs: { kind: 'page', id: PAGE, nid: 'abcdef14' } }),
            { type: 'callout', attrs: { variant: 'warning' }, content: [para(t('No callout here'))] },
            { type: 'image', attrs: { src: 'https://cdn.example.org/x' } },
            para(t('evil', [{ type: 'link', attrs: { href: 'javascript:alert(1)' } }])),
        ],
    };
    const out = sanitizeTiptapJson(LESSON_CORPUS, 'lesson') as { content: N[] };

    it("a heading keeps a whole level of 1 to 6 and nothing else (no alignment, no id)", () => {
        expect(out.content.filter((n) => n.type === 'heading').map((h) => h.attrs ?? null)).toEqual([{ level: 2 }, null, null]);
    });
    it("the card keeps a page's { kind, id, nid } alone, lower-cased; any other kind, or a card inside a paragraph, drops", () => {
        expect(out.content.filter((n) => n.type === 'wikireading')).toEqual([
            { type: 'wikireading', attrs: { kind: 'page', id: PAGE, nid: 'abcdef11' } },
        ]);
        expect(JSON.stringify(out)).not.toContain('abcdef14');
        expect(JSON.stringify(out)).not.toContain('abcdef12');
    });
    it('a card naming nothing that fits drops; the inline link keeps its cleaned attributes', () => {
        expect(JSON.stringify(out)).not.toContain('not-a-uuid');
        const p = out.content.find((n) => JSON.stringify(n).includes('"see "')) as { content: N[] };
        expect(p.content).toEqual([{ type: 'text', text: 'see ' }, { type: 'wikilink', attrs: { kind: 'course', id: PAGE, nid: 'abcdef13' } }]);
    });
    it("nothing the lesson's editor does not hold survives (no callout, image or unsafe link)", () => {
        expect(out.content.some((n) => n.type === 'callout' || n.type === 'image')).toBe(false);
        expect(JSON.stringify(out)).not.toMatch(/javascript:|Hidden title|minutes|owner/);
    });
    it('no other profile keeps the card', () => {
        for (const mode of ['wiki', 'minimal', 'blog', 'wikiPage'] as const) expect(JSON.stringify(sanitizeTiptapJson(LESSON_CORPUS, mode))).not.toContain('wikireading');
    });
});
