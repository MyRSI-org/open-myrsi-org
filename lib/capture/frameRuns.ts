import { netSpans, type NameNet, type TextSpan } from './frameNets.js';

/**
 * The nets over a run of words split across text nodes. A search highlight (`<mark>Jen</mark>ko Ashford`) or a first and last
 * name in two spans leaves no single text node holding the whole name, so the per-node nets miss it.
 *
 * A run is the text nodes, in document order, that share the nearest ancestor that is not inline phrasing: the words a reader
 * sees as one line. The nets run over the run's joined text. A span inside one node is left to the per-node nets. Two blocks
 * never join: a table cell, a paragraph or a list item ends a run.
 */

const INLINE: ReadonlySet<string> = new Set([
    'a', 'abbr', 'b', 'bdi', 'bdo', 'cite', 'code', 'data', 'del', 'dfn', 'em', 'font', 'i', 'ins', 'kbd', 'label', 'mark', 'q',
    's', 'samp', 'small', 'span', 'strong', 'sub', 'sup', 'time', 'u', 'var',
]);

/** Text that is never words on the page. */
const NOT_WORDS: ReadonlySet<string> = new Set(['script', 'style', 'noscript', 'template', 'textarea', 'title']);

const SHOW_TEXT = 4;

const tagOf = (n: Node): string => (n.nodeType === 1 ? (n as Element).localName.toLowerCase() : '');

/** The block a text node's words sit in: its nearest ancestor that is not inline phrasing. */
function runRootOf(t: Text): Node | null {
    let n: Node | null = t.parentNode;
    while (n && n.nodeType === 1 && INLINE.has(tagOf(n))) n = n.parentNode;
    return n;
}

function cutRun(run: readonly Text[], net: NameNet, out: Map<Text, TextSpan[]>): void {
    const starts: number[] = [];
    let at = 0;
    for (const t of run) { starts.push(at); at += t.data.length; }
    const joined = run.map((t) => t.data).join('');
    for (const s of netSpans(joined, net)) {
        const pieces: Array<{ i: number; start: number; end: number }> = [];
        for (let i = 0; i < run.length; i++) {
            const from = Math.max(s.start, starts[i]);
            const to = Math.min(s.end, starts[i] + run[i].data.length);
            if (to > from) pieces.push({ i, start: from - starts[i], end: to - starts[i] });
        }
        if (pieces.length < 2) continue;
        pieces.forEach((p, n) => {
            const span: TextSpan = { start: p.start, end: p.end, kind: s.kind, revealable: s.revealable, ...(n > 0 ? { cont: true } : {}) };
            const t = run[p.i];
            out.set(t, [...(out.get(t) ?? []), span]);
        });
    }
}

/** Every text node under `root` that holds a piece of a name, a classified title or a token split across nodes, with its pieces. */
export function crossingSpans(root: Node, net: NameNet): Map<Text, TextSpan[]> {
    const out = new Map<Text, TextSpan[]>();
    const doc = root.ownerDocument ?? (root as Document);
    if (typeof doc.createTreeWalker !== 'function') return out;
    const walker = doc.createTreeWalker(root, SHOW_TEXT);
    let run: Text[] = [];
    let key: Node | null = null;
    const flush = () => { if (run.length > 1) cutRun(run, net, out); run = []; };
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const t = node as Text;
        const block = runRootOf(t);
        if (block && NOT_WORDS.has(tagOf(block))) { flush(); key = null; continue; }
        if (block !== key) { flush(); key = block; }
        run.push(t);
    }
    flush();
    return out;
}
