// lib/wiki/linkNode.ts: the link node's kinds, its cleaned and stored shapes, the walker, nids and heading ids.
import { describe, it, expect } from 'vitest';
import {
    WIKI_LINK_KINDS, WIKI_LINK_NODE, WIKI_CATALOGUE_LINK_KINDS, cleanWikiLinkAttrs, toStoredWikiLink, collectWikiLinks,
    mapWikiLinks, newNid, assignNids, isValidNid, headingIdFor, assignHeadingIds,
} from '../lib/wiki/linkNode';

const PAGE = 'c0000000-0000-4000-8000-000000000001';
type N = Record<string, unknown>;
const link = (attrs: N): N => ({ type: WIKI_LINK_NODE, attrs });
const para = (...content: unknown[]): N => ({ type: 'paragraph', content });
const doc = (...content: unknown[]): N => ({ type: 'doc', content });

describe('the node, cleaned', () => {
    it('every kind is admitted; any other word drops the node', () => {
        for (const kind of WIKI_LINK_KINDS) expect(cleanWikiLinkAttrs({ kind, id: kind === 'page' ? PAGE : '12' }), kind).toEqual({ kind, id: kind === 'page' ? PAGE : '12' });
        for (const kind of ['Page', 'warrant', 'operation_order', '', 7, null]) expect(cleanWikiLinkAttrs({ kind, id: '12', label: 'x' })).toBeNull();
        expect(cleanWikiLinkAttrs(null)).toBeNull();
        expect(cleanWikiLinkAttrs(['page'])).toBeNull();
    });
    it('the platform catalogues are three of the kinds, and only they', () => {
        expect([...WIKI_CATALOGUE_LINK_KINDS]).toEqual(['ship', 'blueprint', 'item']);
    });
    it("a page's id is a uuid, read lower-case; any other kind's id 1 to 128 characters; a misfit id is dropped", () => {
        expect(cleanWikiLinkAttrs({ kind: 'page', id: ` ${PAGE.toUpperCase()} ` })?.id).toBe(PAGE);
        expect(cleanWikiLinkAttrs({ kind: 'page', id: 'not-a-uuid', nid: 'abcdef' })).toEqual({ kind: 'page', nid: 'abcdef' });
        expect(cleanWikiLinkAttrs({ kind: 'member', id: '4821' })?.id).toBe('4821');
        expect(cleanWikiLinkAttrs({ kind: 'member', id: 'x'.repeat(128) })?.id).toHaveLength(128);
        expect(cleanWikiLinkAttrs({ kind: 'member', id: 'x'.repeat(129), nid: 'abcdef' })).toEqual({ kind: 'member', nid: 'abcdef' });
        expect(cleanWikiLinkAttrs({ kind: 'member', id: 4821, nid: 'abcdef' })).toEqual({ kind: 'member', nid: 'abcdef' });
    });
    it('a nid that misses its pattern is dropped; words are one line of at most 200 characters', () => {
        expect(cleanWikiLinkAttrs({ kind: 'page', label: 'x', nid: 'short' })).toEqual({ kind: 'page', label: 'x' });
        expect(cleanWikiLinkAttrs({ kind: 'page', label: 'x', nid: 'has space1' })).toEqual({ kind: 'page', label: 'x' });
        expect(cleanWikiLinkAttrs({ kind: 'page', label: '  Fleet \n doctrine\t ' })?.label).toBe('Fleet doctrine');
        const long = cleanWikiLinkAttrs({ kind: 'page', label: '\u{1F600}'.repeat(250) })?.label ?? '';
        expect(Array.from(long)).toHaveLength(200);
    });
    it("a projection's title, meta and state never survive; a node naming nothing is dropped", () => {
        expect(cleanWikiLinkAttrs({ kind: 'member', id: '7', nid: 'abcdef', title: 'J. Vance', meta: 'Pilot', state: 'removed' }))
            .toEqual({ kind: 'member', id: '7', nid: 'abcdef' });
        expect(cleanWikiLinkAttrs({ kind: 'page', label: '   ' })).toBeNull();
        expect(cleanWikiLinkAttrs({ kind: 'subject' })).toBeNull();
    });
});

describe('the node, stored: only a red link keeps words', () => {
    it('a target keeps kind, id and nid, never its words', () => {
        expect(toStoredWikiLink({ kind: 'subject', id: '42', nid: 'abcdef', label: 'Hidden subject' })).toEqual({ kind: 'subject', id: '42', nid: 'abcdef' });
        expect(toStoredWikiLink({ kind: 'page', id: PAGE, nid: 'abcdef', label: 'Classified title' })).toEqual({ kind: 'page', id: PAGE, nid: 'abcdef' });
    });
    it('a page with no id keeps its words (red); any other kind with no id keeps only kind and nid (withheld)', () => {
        expect(toStoredWikiLink({ kind: 'page', nid: 'abcdef', label: 'Wanted page' })).toEqual({ kind: 'page', nid: 'abcdef', label: 'Wanted page' });
        expect(toStoredWikiLink({ kind: 'member', nid: 'abcdef', label: 'Somebody' })).toEqual({ kind: 'member', nid: 'abcdef' });
    });
});

describe('the walker', () => {
    const nested = doc(
        para('a', link({ kind: 'page', id: PAGE, nid: 'nid001' })),
        { type: 'bulletList', content: [{ type: 'listItem', content: [para(link({ kind: 'member', id: '7', nid: 'nid002' }))] }] },
        { type: 'table', content: [{ type: 'tableRow', content: [{ type: 'tableCell', content: [para(link({ kind: 'page', label: 'Red', nid: 'nid003' }))] }] }] },
        { type: 'callout', attrs: { variant: 'info' }, content: [para(link({ kind: 'warrant', id: '1' }), link({ kind: 'unit', id: '3', nid: 'nid004' }))] },
        { type: 'details', content: [{ type: 'detailsContent', content: [para(link({ kind: 'hull', id: '9', nid: 'nid005' }))] }] },
        // A node held in attrs or marks is not in the document.
        { type: 'paragraph', attrs: { hidden: link({ kind: 'page', id: PAGE }) }, content: [{ type: 'text', text: 'x', marks: [link({ kind: 'page', id: PAGE })] }] },
    );

    it('collects every link node in document order, through lists, tables, callouts and collapsibles, cleaned', () => {
        expect(collectWikiLinks(nested).map((a) => a.nid)).toEqual(['nid001', 'nid002', 'nid003', 'nid004', 'nid005']);
        expect(collectWikiLinks(nested)[2]).toEqual({ kind: 'page', label: 'Red', nid: 'nid003' });
        expect(collectWikiLinks({})).toEqual([]);
        expect(collectWikiLinks('doc')).toEqual([]);
    });

    it('maps each node in place: kept, replaced (by words), or dropped; the input is not touched', () => {
        const before = JSON.stringify(nested);
        const out = mapWikiLinks(nested, (attrs) => {
            if (!attrs) return null;
            if (attrs.kind === 'member') return { type: 'text', text: 'a member' };
            if (attrs.nid === 'nid003') return null;
            return { type: WIKI_LINK_NODE, attrs: toStoredWikiLink(attrs) };
        });
        expect(JSON.stringify(nested)).toBe(before);
        expect(collectWikiLinks(out).map((a) => a.nid)).toEqual(['nid001', 'nid004', 'nid005']);
        expect(JSON.stringify(out)).toContain('"text":"a member"');
        expect(JSON.stringify(out)).not.toContain('warrant');
        expect(JSON.stringify(out)).not.toContain('"Red"');
    });
});

describe('nids', () => {
    it('a fresh nid fits the pattern, and two are never the same', () => {
        const seen = new Set<string>();
        for (let i = 0; i < 200; i++) {
            const n = newNid();
            expect(isValidNid(n), n).toBe(true);
            seen.add(n);
        }
        expect(seen.size).toBe(200);
    });

    it('the first holder keeps its nid; a missing, malformed or repeated one is replaced; the rest is cleaned', () => {
        let i = 0;
        const make = (): string => `fresh${String(++i).padStart(3, '0')}`;
        const d = doc(
            para(link({ kind: 'page', id: PAGE, nid: 'keep01', title: 'T' })),
            para(link({ kind: 'page', id: PAGE, nid: 'keep01' })),
            para(link({ kind: 'member', id: '7' })),
            para(link({ kind: 'member', id: '8', nid: 'bad nid' })),
            para(link({ kind: 'nonsense', id: '9', nid: 'keep02' })),
            para(link({ kind: 'page', label: 'Red', nid: 'keep03' })),
        );
        const before = JSON.stringify(d);
        const out = assignNids(d, make);
        expect(JSON.stringify(d)).toBe(before);
        expect(collectWikiLinks(out)).toEqual([
            { kind: 'page', id: PAGE, nid: 'keep01' },
            { kind: 'page', id: PAGE, nid: 'fresh001' },
            { kind: 'member', id: '7', nid: 'fresh002' },
            { kind: 'member', id: '8', nid: 'fresh003' },
            { kind: 'page', label: 'Red', nid: 'keep03' },
        ]);
    });

    it('a maker that only repeats a held nid is refused, never looped on', () => {
        const d = doc(para(link({ kind: 'page', id: PAGE, nid: 'same01' })), para(link({ kind: 'page', id: PAGE })));
        expect(() => assignNids(d, () => 'same01')).toThrow('assignNids');
    });
});

describe('heading ids', () => {
    it('a stored id that fits is kept, else h<n> by place among the top-level headings', () => {
        expect(headingIdFor({ id: 'fleet-doctrine' }, 3)).toBe('fleet-doctrine');
        expect(headingIdFor({ id: '9bad' }, 3)).toBe('h3');
        expect(headingIdFor({ id: 'x'.repeat(65) }, 1)).toBe('h1');
        expect(headingIdFor({ id: '<img onerror=1>' }, 2)).toBe('h2');
        expect(headingIdFor(undefined, 4)).toBe('h4');
    });

    it('writes each top-level heading its id and touches nothing else (a nested heading starts no section)', () => {
        const nestedHeading = { type: 'heading', attrs: { level: 3 }, content: [{ type: 'text', text: 'In a list' }] };
        const d = doc(
            para('intro'),
            { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: 'One' }] },
            { type: 'bulletList', content: [{ type: 'listItem', content: [nestedHeading] }] },
            { type: 'heading', attrs: { level: 2, id: 'keep-me', textAlign: 'center' } },
            { type: 'heading' },
        );
        const out = assignHeadingIds(d) as { content: N[] };
        expect(out.content.filter((n) => n.type === 'heading').map((n) => n.attrs)).toEqual([
            { level: 2, id: 'h1' }, { level: 2, id: 'keep-me', textAlign: 'center' }, { id: 'h3' },
        ]);
        expect(out.content[2]).toBe((d.content as N[])[2]);
        expect((d.content as N[])[1].attrs).toEqual({ level: 2 });
    });

    // A saved page's headings hold h1 h2 h3; an edit then adds, cuts or copies a heading.
    const H = (text: string, id?: string): N => ({ type: 'heading', attrs: { level: 2, ...(id === undefined ? {} : { id }) }, content: [{ type: 'text', text }] });
    const idsOf = (d: unknown): string[] => ((d as { content: N[] }).content).filter((n) => n.type === 'heading')
        .map((n) => `${((n.content as N[])[0]).text as string}=${(n.attrs as N).id as string}`);
    const saved = assignHeadingIds(doc(H('Alpha'), para(), H('Bravo'), para(), H('Charlie'), para())) as { content: N[] };

    it('a heading added above saved ones never takes a saved id', () => {
        expect(idsOf(saved)).toEqual(['Alpha=h1', 'Bravo=h2', 'Charlie=h3']);
        expect(idsOf(assignHeadingIds(doc(H('New'), para(), ...saved.content)))).toEqual(['New=h1-2', 'Alpha=h1', 'Bravo=h2', 'Charlie=h3']);
    });

    it('a heading added after a cut never takes a saved id', () => {
        expect(idsOf(assignHeadingIds(doc(...saved.content.slice(2), H('Delta'), para())))).toEqual(['Bravo=h2', 'Charlie=h3', 'Delta=h3-2']);
    });

    it('of two headings holding one id the first keeps it; a malformed id takes the first free one', () => {
        expect(idsOf(assignHeadingIds(doc(H('One', 'h2'), H('Copy', 'h2'), H('Bad', '9bad'), H('Next', 'h3-2')))))
            .toEqual(['One=h2', 'Copy=h2-2', 'Bad=h3', 'Next=h3-2']);
        expect(idsOf(assignHeadingIds(doc(H('A', 'x'), H('B', 'h2'), H('C', 'x'), H('D', 'h3'), H('E', 'h3-2')))))
            .toEqual(['A=x', 'B=h2', 'C=h3-3', 'D=h3', 'E=h3-2']);
    });

    it('a second save changes nothing', () => {
        const once = assignHeadingIds(doc(H('New'), H('Alpha', 'h1'), H('Dup', 'h1'), H('Bad', '<x>')));
        expect(assignHeadingIds(once)).toEqual(once);
    });
});
