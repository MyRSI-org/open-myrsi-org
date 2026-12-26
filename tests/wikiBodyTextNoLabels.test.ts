// The clone tools' 034-proof holds the SQL to a copy of the rule on these same fixtures; here the TypeScript is held
// to the proof's expected answers, and to the proof's copy itself over generated documents. The two rules the plan
// names: a link node's label is never in a section, and words never fuse across blocks.
import { describe, it, expect } from 'vitest';
import { pageText, pageTextChars, WIKI_PAGE_TEXT_MAX } from '../lib/wiki/bodyText';
import { assignHeadingIds } from '../lib/wiki/linkNode';

// ── The proof's fixtures (a separate proof: 034-proof/prove034.mjs), verbatim ──
const pid = (n: number): string => `${n < 900 ? 'c' : 'e'}0000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
type N = Record<string, unknown>;
const doc = (...content: unknown[]): N => ({ type: 'doc', content });
const para = (...kids: unknown[]): N => ({ type: 'paragraph', content: kids.map((k) => (typeof k === 'string' ? { type: 'text', text: k } : k)) });
const head = (kids: unknown[], attrs?: N): N => ({ type: 'heading', attrs: { level: 2, ...(attrs ?? {}) }, content: kids.map((k) => (typeof k === 'string' ? { type: 'text', text: k } : k)) });
const item = (...content: unknown[]): N => ({ type: 'listItem', content });
const cell = (t: string, x = 'tableCell'): N => ({ type: x, content: [para(t)] });
const LONG = '\u{1F600}'.repeat(5) + 'x'.repeat(300);
const FIX = {
    two: doc(para('First paragraph here.'), para('Second one.')),
    list: doc({ type: 'bulletList', content: [item(para('alpha')), item(para('beta'), { type: 'bulletList', content: [item(para('gamma'))] })] },
        { type: 'orderedList', attrs: { start: 1 }, content: [item(para('one')), item(para('two'))] }),
    table: doc({ type: 'table', content: [
        { type: 'tableRow', content: [cell('Name', 'tableHeader'), cell('Role', 'tableHeader')] },
        { type: 'tableRow', content: [cell('Vance'), cell('Pilot')] }] }),
    heads: doc(
        para('Intro words.'),
        head(['Sec', { type: 'text', text: 'tion', marks: [{ type: 'bold' }] }, { type: 'text', text: ' One', marks: [{ type: 'italic' }] }]),
        para('body one ', { type: 'wikilink', attrs: { kind: 'page', id: pid(1), nid: 'abcdef12', label: 'SECRET LABEL' } }, ' after link', { type: 'hardBreak' }, 'next line'),
        head(['Second'], { id: 'custom-id' }),
        { type: 'bulletList', content: [item(head(['Nested heading']), para('under nested'))] },
        head(['Third'], { id: '9bad' }),
        para({ type: 'text', text: 'linked text', marks: [{ type: 'link', attrs: { href: 'https://example.org' } }] }),
        { type: 'heading', attrs: { level: 3 } },
        para('tail')),
    old: {},
    long: doc(para(LONG), para('y'.repeat(100100))),
    gate: doc(para('Intro'), head(['Weather']), para('zephyr winds today')),
};

// ── The proof's copy of the rule, verbatim: the oracle 034's SQL was proved equal to ──
const isObj = (x: any): boolean => x !== null && typeof x === 'object' && !Array.isArray(x);
const isTextK = (k: any): boolean => isObj(k) && k.type === 'text' && typeof k.text === 'string';
function textLines(node: any): string[] {
    if (!isObj(node) || !Array.isArray(node.content)) return [];
    const kids = node.content;
    if (kids.some(isTextK)) return [kids.map((k: any) => (isTextK(k) ? k.text : isObj(k) && k.type === 'hardBreak' ? '\n' : '')).join('')];
    return kids.flatMap(textLines);
}
const cp = (s: string, n: number): string => Array.from(s).slice(0, n).join('');
const HEADING_ID = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/;
function proofPageText(d: any): unknown {
    const top = isObj(d) && Array.isArray(d.content) ? d.content : [];
    const sections: unknown[] = [];
    let ord = 0, headingId: string | null = null, heading: string | null = null, lines: string[] = [];
    const flush = (): void => { sections.push({ ord, heading_id: headingId, heading, body_text: cp(lines.join('\n'), 100000) }); };
    for (const node of top) {
        if (isObj(node) && node.type === 'heading') {
            flush();
            ord++;
            const id = isObj(node.attrs) ? node.attrs.id : undefined;
            headingId = typeof id === 'string' && HEADING_ID.test(id) ? id : `h${ord}`;
            heading = cp(textLines(node)[0] ?? '', 200);
            lines = [];
        } else lines.push(...textLines(node));
    }
    flush();
    const excerpt = cp((sections as any[]).map((s) => s.body_text).join('\n').replace(/[ \t\n\r]+/g, ' ').replace(/^ +| +$/g, ''), 200).replace(/ +$/, '');
    const words = (sections as any[]).flatMap((s) => [s.heading ?? '', s.body_text]).join('\n');
    return { sections, excerpt, word_count: (words.match(/[^ \t\n\r]+/g) ?? []).length };
}

describe("the proof's fixtures, the proof's answers", () => {
    it('two paragraphs: one section 0, the blocks a newline apart (never fused)', () => {
        expect(pageText(FIX.two)).toEqual({
            sections: [{ ord: 0, heading_id: null, heading: null, body_text: 'First paragraph here.\nSecond one.' }],
            excerpt: 'First paragraph here. Second one.',
            word_count: 5,
        });
    });
    it('a list: each item a line, nested ones in order', () => {
        expect(pageText(FIX.list).sections[0].body_text).toBe('alpha\nbeta\ngamma\none\ntwo');
    });
    it('a table: each cell a line', () => {
        expect(pageText(FIX.table).sections[0].body_text).toBe('Name\nRole\nVance\nPilot');
    });
    it('headings: a section per top-level heading; marks joined; a stored id kept, a bad one h<n>; an empty heading', () => {
        const hs = pageText(FIX.heads).sections;
        expect(hs.map((s) => [s.ord, s.heading_id, s.heading])).toEqual([[0, null, null], [1, 'h1', 'Section One'], [2, 'custom-id', 'Second'], [3, 'h3', 'Third'], [4, 'h4', '']]);
        expect(hs[1].body_text).toBe('body one  after link\nnext line');
        expect(hs[2].body_text).toBe('Nested heading\nunder nested');
    });
    it('headings: 19 words (headings counted), the excerpt the bodies alone', () => {
        const t = pageText(FIX.heads);
        expect(t.word_count).toBe(19);
        expect(t.excerpt).toBe('Intro words. body one after link next line Nested heading under nested linked text tail');
    });
    it('a long body: cut at 100,000 characters, the excerpt at 200 (code points, five emoji first), two words', () => {
        const t = pageText(FIX.long);
        expect(Array.from(t.sections[0].body_text).length).toBe(100000);
        expect(Array.from(t.excerpt).length).toBe(200);
        expect(Array.from(t.excerpt).slice(0, 5).join('')).toBe('\u{1F600}'.repeat(5));
        expect(t.word_count).toBe(2);
        expect(pageTextChars(t)).toBe(WIKI_PAGE_TEXT_MAX);
    });
    it('an old {} body: one empty section 0', () => {
        expect(pageText(FIX.old)).toEqual({ sections: [{ ord: 0, heading_id: null, heading: null, body_text: '' }], excerpt: '', word_count: 0 });
        expect(pageText(null)).toEqual(pageText(FIX.old));
    });
    it('the gate page: the intro is section 0, the heading section 1', () => {
        expect(pageText(FIX.gate).sections).toEqual([
            { ord: 0, heading_id: null, heading: null, body_text: 'Intro' },
            { ord: 1, heading_id: 'h1', heading: 'Weather', body_text: 'zephyr winds today' },
        ]);
    });
    it('every fixture equals the proof\'s copy of the rule', () => {
        for (const [name, fx] of Object.entries(FIX)) expect(pageText(fx), name).toEqual(proofPageText(fx));
    });
});

describe('a label is never in a section, and blocks never fuse', () => {
    const SECRET = 'Operation Nightfall Roster';
    const linked = doc(
        para('Before ', { type: 'wikilink', attrs: { kind: 'page', label: SECRET, nid: 'aaaaaa01' } }, ' after'),
        head(['Plan ', { type: 'wikilink', attrs: { kind: 'subject', id: '42', label: SECRET, nid: 'aaaaaa02' } }]),
        para({ type: 'wikilink', attrs: { kind: 'member', id: '7', label: SECRET, title: SECRET, nid: 'aaaaaa03' } }),
        { type: 'bulletList', content: [item(para({ type: 'wikilink', attrs: { kind: 'page', label: SECRET } }, 'listed'))] },
    );

    it("no link node's label, title or any attribute reaches a heading, a body, the excerpt or the count", () => {
        const t = pageText(linked);
        expect(JSON.stringify(t)).not.toContain('Nightfall');
        expect(t.sections.map((s) => [s.heading, s.body_text])).toEqual([[null, 'Before  after'], ['Plan ', 'listed']]);
        expect(t.word_count).toBe(4);
    });

    it('a paragraph holding only a link node adds no line', () => {
        expect(pageText(doc(para('a'), para({ type: 'wikilink', attrs: { kind: 'page', label: 'x y z' } }), para('b'))).sections[0].body_text).toBe('a\nb');
    });

    it('two blocks ending and starting in a letter stay two words; a hardBreak is a line', () => {
        const t = pageText(doc(para('alpha'), para('beta'), { type: 'blockquote', content: [para('gam', { type: 'hardBreak' }, 'ma')] }));
        expect(t.sections[0].body_text).toBe('alpha\nbeta\ngam\nma');
        expect(t.word_count).toBe(4);
        expect(t.excerpt).toBe('alpha beta gam ma');
    });

    it('inside one block, text nodes join with nothing between (a mark never splits a word)', () => {
        expect(pageText(doc(para('pre', { type: 'text', text: 'fix', marks: [{ type: 'bold' }] }))).word_count).toBe(1);
    });
});

describe('the save path and the renderer agree with the extractor on heading ids', () => {
    it('on a document whose headings hold no clashing id, writing the ids (assignHeadingIds) leaves every section as it was', () => {
        for (const [name, fx] of Object.entries(FIX)) {
            const ids = pageText(fx).sections.map((s) => s.heading_id).filter((id) => id !== null);
            expect(new Set(ids).size, `${name} has no clash`).toBe(ids.length);
            expect(pageText(assignHeadingIds(fx)), name).toEqual(pageText(fx));
        }
    });

    it('after the ids are written, no two sections share a heading id and a saved heading keeps its own', () => {
        const saved = assignHeadingIds(doc(head(['Alpha']), para('a'), head(['Bravo']), para('b'), head(['Charlie']), para('c'))) as { content: unknown[] };
        const byHeading = (d: unknown): Record<string, string | null> => Object.fromEntries(pageText(assignHeadingIds(d)).sections
            .filter((s) => s.heading !== null).map((s) => [s.heading as string, s.heading_id]));
        for (const edited of [
            doc(head(['New']), para('n'), ...saved.content),
            doc(...saved.content.slice(2), head(['Delta']), para('d')),
            doc(...saved.content, head(['Copy'], { id: 'h1' }), para('x')),
        ]) {
            const ids = pageText(assignHeadingIds(edited)).sections.map((s) => s.heading_id).filter((id) => id !== null);
            expect(new Set(ids).size).toBe(ids.length);
            const got = byHeading(edited);
            for (const [h, id] of Object.entries({ Alpha: 'h1', Bravo: 'h2', Charlie: 'h3' })) if (h in got) expect(got[h], h).toBe(id);
        }
    });
});

// A small generated corpus: every node shape the rule distinguishes, nested, against the proof's copy.
describe('generated documents equal the proof\'s copy of the rule', () => {
    it('500 documents', () => {
        let seed = 20261020;
        const rnd = (n: number): number => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n; };
        const words = ['a', 'bb', ' ', '  c ', '\t', 'd\ne', '\u{1F600}', 'x'.repeat(150), ''];
        const leaf = (): unknown => [
            () => ({ type: 'text', text: words[rnd(words.length)] }),
            () => ({ type: 'hardBreak' }),
            () => ({ type: 'wikilink', attrs: { kind: 'page', label: 'LABEL' } }),
            () => ({ type: 'image', attrs: { src: 'https://x/y.png' } }),
            () => ({ type: 'text', text: 7 }),
            () => 'stray',
        ][rnd(6)]();
        const block = (depth: number): unknown => {
            const kind = rnd(depth > 2 ? 2 : 5);
            if (kind < 2) return { type: rnd(2) ? 'paragraph' : 'codeBlock', content: Array.from({ length: rnd(4) }, leaf) };
            if (kind === 2) return { type: 'heading', attrs: { level: 2, ...(rnd(2) ? { id: ['ok-id', '9no', 7][rnd(3)] } : {}) }, content: Array.from({ length: rnd(3) }, leaf) };
            return { type: ['bulletList', 'blockquote', 'tableRow'][rnd(3)], content: Array.from({ length: rnd(3) + 1 }, () => block(depth + 1)) };
        };
        for (let i = 0; i < 500; i++) {
            const d = { type: 'doc', content: Array.from({ length: rnd(8) }, () => block(0)) };
            expect(pageText(d)).toEqual(proofPageText(d));
        }
    });
});
