import { CAPTURE_ATTR } from './marks.js';
import { fillerOf, mergeSpans, netSpans, type NameNet } from './frameNets.js';
import { attrsToDrop } from './frameClone.js';
import { crossingSpans } from './frameRuns.js';

/**
 * The last pass. modern-screenshot hands its finished SVG to `onCreateForeignObjectSvg` before it is serialised
 *
 * - a marked block (`data-capture` classified, name or secret) holds nothing; a revealed name keeps its words only while the
 *   reveal is on;
 * - every text node passes the three nets (a caught run becomes figure spaces), and so does every run of inline text, so a name
 *   split over two nodes is caught whole (frameRuns.ts);
 * - An address that is not a local reference or an inlined image goes.
 *
 * Returns how many things it had to take out: zero on a clone built by frameClone.ts.
 */
export interface SweepOptions {
    net: NameNet;
    reveal: boolean;
}

const PSEUDO_CONTENT = /content:\s*(['"])((?:(?!\1).)*)\1/g;
const WORDY = /[\p{L}\p{N}]/u;

export function sweepPseudoContent(css: string): { css: string; caught: number } {
    let caught = 0;
    const out = css.replace(PSEUDO_CONTENT, (all, q: string, inner: string) => {
        if (!WORDY.test(inner)) return all;
        caught += 1;
        return `content: ${q}${q}`;
    });
    return { css: out, caught };
}

const MARKED = new Set(['classified', 'name', 'secret']);

/** Anything but white space and the filler (U+2007): a word in a block. */
const ONLY_FILLER = /[^\s\u2007]/u;

export function sweepFrame(root: Element, opts: SweepOptions): number {
    let caught = 0;
    const forced = crossingSpans(root, opts.net);
    const walk = (node: Node, revealed: boolean, inStyle: boolean) => {
        if (node.nodeType === 3) {
            const text = node as Text;
            if (inStyle) {
                const swept = sweepPseudoContent(text.data);
                if (swept.caught > 0) { text.data = swept.css; caught += swept.caught; }
                return;
            }
            const pieces = forced.get(text);
            const spans = (pieces ? mergeSpans([...netSpans(text.data, opts.net), ...pieces]) : netSpans(text.data, opts.net))
                .filter((s) => !(revealed && opts.reveal && s.revealable));
            if (spans.length === 0) return;
            let data = text.data;
            for (const s of [...spans].reverse()) data = data.slice(0, s.start) + fillerOf(data.slice(s.start, s.end), s.end - s.start) + data.slice(s.end);
            text.data = data;
            caught += spans.length;
            return;
        }
        if (node.nodeType !== 1) {
            if (node.nodeType === 8) { node.parentNode?.removeChild(node); }
            return;
        }
        const el = node as Element;
        const tag = el.localName.toLowerCase();
        const nowRevealed = revealed || el.hasAttribute('data-capture-revealed');
        const mark = el.getAttribute(CAPTURE_ATTR);
        if (mark !== null && !(nowRevealed && opts.reveal && mark === 'name')) {
            // A block: only filler may stand in it.
            for (const child of Array.from(el.childNodes)) {
                if (child.nodeType === 3 && !ONLY_FILLER.test((child as Text).data)) continue;
                el.removeChild(child);
                caught += 1;
            }
            if (!MARKED.has(mark)) el.setAttribute(CAPTURE_ATTR, 'classified');
        }
        if (tag !== 'style') {
            for (const a of attrsToDrop(el, opts.net, false, nowRevealed && opts.reveal)) {
                // The renderer inlines what it draws; anything else that still points away is dropped.
                el.removeAttribute(a);
                caught += 1;
            }
            for (const a of ['src', 'href', 'xlink:href']) {
                const v = el.getAttribute(a);
                if (v !== null && v !== '' && !v.startsWith('data:') && !v.startsWith('#') && !v.startsWith('blob:')) {
                    el.removeAttribute(a);
                    caught += 1;
                }
            }
        }
        for (const child of Array.from(el.childNodes)) walk(child, nowRevealed, inStyle || tag === 'style');
    };
    walk(root, false, false);
    return caught;
}
