// @vitest-environment jsdom
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import postcss from 'postcss';

// =============================================================================
// Print / PDF of a document (the training record): index.css's print rules hide everything but the element marked
// [data-print-document], and ONLY while one is on the page. A page with no document (the Wiki reader, an operation,
// Finances, the Awards tab with the record closed) prints as it always did, never a blank sheet. The rules are read
// from index.css and applied by their OWN selectors to a page (jsdom matches :has and :not), so the test asks the
// question print asks: which elements does this stylesheet leave undrawn?
// =============================================================================

/** Every selector inside `@media print` that sets display: none. */
const hiders: string[] = (() => {
    const out: string[] = [];
    postcss.parse(readFileSync('index.css', 'utf8')).walkAtRules('media', (at) => {
        if (!/\bprint\b/.test(at.params)) return;
        at.walkRules((rule) => {
            if (rule.nodes.some((d) => d.type === 'decl' && d.prop === 'display' && /\bnone\b/.test(d.value))) out.push(...rule.selectors);
        });
    });
    return out;
})();

/** An element is drawn under print when neither it nor any ancestor is hidden by a print rule. */
function drawn(el: Element, hidden: ReadonlySet<Element>): boolean {
    for (let at: Element | null = el; at; at = at.parentElement) if (hidden.has(at)) return false;
    return true;
}
function hiddenUnderPrint(): Set<Element> {
    const hidden = new Set<Element>();
    for (const sel of hiders) document.querySelectorAll(sel).forEach((e) => hidden.add(e));
    return hidden;
}
const byText = (text: string): Element => {
    const el = Array.from(document.body.querySelectorAll('*')).find((e) => e.children.length === 0 && e.textContent === text);
    if (!el) throw new Error(`no element reads ${text}`);
    return el;
};

describe('Print / PDF hides the page only while a document is on it', () => {
    it('index.css has print rules that hide (else this test proves nothing)', () => {
        expect(hiders.length).toBeGreaterThanOrEqual(2);
    });

    it('a page with no document keeps every element under print', () => {
        document.body.innerHTML = `
            <div id="root"><div class="shell">
                <nav><a href="?view=wiki">Wiki</a></nav>
                <main><h1>Standing orders</h1><p>Every pilot logs the sortie.</p><button>Edit</button></main>
            </div></div>`;
        const hidden = hiddenUnderPrint();
        expect([...hidden]).toEqual([]);
        for (const t of ['Wiki', 'Standing orders', 'Every pilot logs the sortie.', 'Edit']) expect(drawn(byText(t), hidden), t).toBe(true);
    });

    it('a page with a document prints the document alone: the rest of the page and its marked controls go', () => {
        document.body.innerHTML = `
            <div id="root"><div class="shell">
                <nav><a href="?view=wiki">Wiki</a></nav>
                <main>
                    <section><article data-print-document>
                        <h1>Training record</h1><p>Field Medic</p><button data-print-hide>Print / PDF</button>
                    </article></section>
                    <aside><p>Who can open it</p></aside>
                </main>
            </div></div>`;
        const hidden = hiddenUnderPrint();
        for (const t of ['Training record', 'Field Medic']) expect(drawn(byText(t), hidden), t).toBe(true);
        for (const t of ['Wiki', 'Who can open it', 'Print / PDF']) expect(drawn(byText(t), hidden), t).toBe(false);
    });
});
