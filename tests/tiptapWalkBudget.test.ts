import { describe, it, expect } from 'vitest';
import { sanitizeTiptapJson, tiptapJsonToSafeHtml } from '../lib/tiptapValidate';

// =============================================================================
// The Tiptap walkers are bounded
// =============================================================================
// sanitizeNode and emitNode are plain recursion over caller-supplied JSON, and
// every save path that reaches them — wiki pages, news posts, legislation,
// academy lessons, government structure, the public blurb — is a member- or
// staff-tier write of a body the client composes.
//
// What comes out is a RangeError thrown from the middle of a sanitiser, from a
// handler that expected at worst a validation error — so it surfaces as a 500
// rather than a refusal, and one member-tier POST can do it repeatedly.
//
// Width is the same problem from the other side: a flat document of a million
// tiny nodes is cheap to send and expensive to walk, sanitise and re-emit as
// HTML, on the shared service-role worker.
//
// Both caps are sized far above any real document — the deepest legitimate
// nesting is a table cell inside a list item inside a blockquote inside a
// callout, which is single digits.

/** A doc nested `depth` levels deep, each level a blockquote. */
function deepDoc(depth: number) {
    let node: Record<string, unknown> = { type: 'paragraph', content: [{ type: 'text', text: 'x' }] };
    for (let i = 0; i < depth; i++) node = { type: 'blockquote', content: [node] };
    return { type: 'doc', content: [node] };
}

/** A doc with `count` sibling paragraphs. */
function wideDoc(count: number) {
    return {
        type: 'doc',
        content: Array.from({ length: count }, () => ({
            type: 'paragraph', content: [{ type: 'text', text: 'x' }],
        })),
    };
}

describe('depth is bounded', () => {
    it('accepts a realistically nested document', () => {
        // Ten levels is already deeper than anything the editor can produce.
        const out = sanitizeTiptapJson(deepDoc(10), 'wiki');
        expect(out.type).toBe('doc');
        expect(tiptapJsonToSafeHtml(deepDoc(10), 'wiki')).toContain('<blockquote>');
    });

    it('REFUSES a document nested past the cap, with a real error', () => {
        // The property that matters is not merely "it throws" — an unbounded walk
        // also throws, as a RangeError from a stack overflow. This is a refusal the
        // caller can act on and the handler can report.
        expect(() => sanitizeTiptapJson(deepDoc(200), 'wiki')).toThrow(/nested too deeply/i);
    });

    it('refuses BEFORE the stack would overflow, not because of it', () => {
        // If the cap were absent this would be a RangeError; the assertion is on
        // the message, so a stack overflow does not satisfy it.
        let err: unknown;
        try { sanitizeTiptapJson(deepDoc(50_000), 'wiki'); } catch (e) { err = e; }
        expect(err).toBeInstanceOf(Error);
        expect((err as Error).message).toMatch(/nested too deeply/i);
        expect(err).not.toBeInstanceOf(RangeError);
    });

    it('the HTML emitter is bounded too — it re-sanitises first', () => {
        expect(() => tiptapJsonToSafeHtml(deepDoc(50_000), 'blog')).toThrow(/nested too deeply/i);
    });

    it('counts depth through a CALLOUT, which recurses on its own branch', () => {
        // The callout node has its own recursion arm, separate from the generic
        // child walk. A cap threaded through only one of them bounds neither.
        let node: Record<string, unknown> = { type: 'paragraph', content: [{ type: 'text', text: 'x' }] };
        for (let i = 0; i < 5000; i++) node = { type: 'callout', attrs: { variant: 'info' }, content: [node] };
        // 'blog' mode, because callout is only in that allow-set — in 'wiki' the
        // node is dropped before it can recurse at all.
        expect(() => sanitizeTiptapJson({ type: 'doc', content: [node] }, 'blog')).toThrow(/nested too deeply/i);
    });
});

describe('node count is bounded', () => {
    it('accepts a large but realistic document', () => {
        const out = sanitizeTiptapJson(wideDoc(500), 'wiki');
        expect(out.content).toHaveLength(500);
    });

    it('REFUSES a document with too many nodes', () => {
        expect(() => sanitizeTiptapJson(wideDoc(50_000), 'wiki')).toThrow(/too many nodes/i);
    });

    it('the budget is a document TOTAL, not a per-branch allowance', () => {
        // A per-branch counter is the easy mistake: each branch stays under the cap
        // while the document as a whole is unbounded. 40 branches of 1,000 is 40,000
        // nodes and must be refused.
        const doc = {
            type: 'doc',
            content: Array.from({ length: 40 }, () => ({
                type: 'blockquote',
                content: Array.from({ length: 1000 }, () => ({
                    type: 'paragraph', content: [{ type: 'text', text: 'x' }],
                })),
            })),
        };
        expect(() => sanitizeTiptapJson(doc, 'wiki')).toThrow(/too many nodes/i);
    });

    it('counts nodes the sanitiser DROPS as well as the ones it keeps', () => {
        // Otherwise a document of 100k disallowed nodes costs a full walk and is
        // waved through as an empty doc — the work is done either way.
        const doc = {
            type: 'doc',
            content: Array.from({ length: 50_000 }, () => ({ type: 'notARealNode' })),
        };
        expect(() => sanitizeTiptapJson(doc, 'wiki')).toThrow(/too many nodes/i);
    });
});

describe('ordinary documents are untouched', () => {
    it('still sanitises and emits normally', () => {
        const doc = {
            type: 'doc',
            content: [
                { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: 'Title' }] },
                { type: 'paragraph', content: [{ type: 'text', text: 'Body', marks: [{ type: 'bold' }] }] },
            ],
        };
        const html = tiptapJsonToSafeHtml(doc, 'wiki');
        expect(html).toBe('<h2>Title</h2><p><strong>Body</strong></p>');
    });

    it('an empty or non-object input is still an empty doc, not a throw', () => {
        expect(sanitizeTiptapJson(null, 'wiki')).toEqual({ type: 'doc', content: [] });
        expect(sanitizeTiptapJson('nope', 'wiki')).toEqual({ type: 'doc', content: [] });
    });
});

// ---------------------------------------------------------------------------
// __proto__ never survives the sanitiser (GHSA-cp6q-959q-f8rh)
// ---------------------------------------------------------------------------
// Tiptap <3.30.4 had a moderate advisory (CWE-79 + CWE-1321): mergeAttributes()
// turns an OWN `__proto__` key on a node's attrs into inherited, executable DOM
// attributes when the editor renders. We are on the patched line now, but the
// dependency is not the boundary — lib/tiptapValidate.ts is, and it does not
// import Tiptap at all.
//
// sanitizeAttrs is an ALLOWLIST REBUILD: it iterates OUR key list and copies from
// the untrusted attrs, so an attacker-supplied key can never reach the output
// object. That is what kept stored documents safe while the vulnerable version
// was installed, and it is the property worth pinning — a future refactor to
// `{ ...node.attrs }` (the obvious "simplification") would reintroduce the whole
// class silently, on every document already in the database.
describe('prototype-polluting attrs are dropped, not copied', () => {
    // EVERY fixture here is built from a JSON STRING, and that is not incidental.
    //
    // `{ __proto__: value }` written as an object literal is the special syntax that
    // SETS THE PROTOTYPE — it creates no own property, so a test built that way
    // asserts nothing and passes against a sanitiser that copies attrs wholesale.
    // The first version of this block made exactly that mistake; a mutation
    // replacing the allowlist rebuild with `{ ...attrs }` sailed past both
    // __proto__ tests. An attacker's payload arrives through JSON.parse on a
    // request body, which DOES create an own key named __proto__ — and object
    // spread preserves it.
    const doc = (attrsJson: string) => JSON.parse(
        `{"type":"doc","content":[{"type":"image","attrs":{"src":"https://cdn.example/a.png",${attrsJson}}}]}`,
    );

    it('drops a __proto__ attr key', () => {
        const out = sanitizeTiptapJson(doc('"__proto__":{"onerror":"alert(1)"}'), 'wiki');
        const img = out.content[0];

        expect(Object.prototype.hasOwnProperty.call(img.attrs, '__proto__')).toBe(false);
        expect(img.attrs.src).toBe('https://cdn.example/a.png');
    });

    it('does not pollute Object.prototype', () => {
        const doc = JSON.parse('{"type":"doc","content":[{"type":"paragraph","attrs":{"__proto__":{"polluted":"yes"}}}]}');
        sanitizeTiptapJson(doc, 'wiki');
        expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    });

    it('drops any attr key that is not on the allowlist', () => {
        // The general property. onerror/onload are the ones that would matter if a
        // renderer ever spread these onto a DOM element.
        const img = sanitizeTiptapJson(
            doc('"onerror":"alert(1)","onload":"alert(2)","constructor":"x"'), 'wiki',
        ).content[0];
        expect(Object.keys(img.attrs).sort()).toEqual(['src']);
    });

    it('emits no injected attribute in the HTML', () => {
        const html = tiptapJsonToSafeHtml(doc('"__proto__":{"onerror":"alert(1)"}'), 'wiki');
        expect(html).not.toContain('onerror');
        expect(html).not.toContain('__proto__');
        expect(html).toContain('<img src="https://cdn.example/a.png"');
    });

    it('a node TYPE of __proto__ is refused like any unknown node', () => {
        const doc = { type: 'doc', content: [{ type: '__proto__', content: [] }] };
        expect(sanitizeTiptapJson(doc, 'wiki').content ?? []).toEqual([]);
    });
});
