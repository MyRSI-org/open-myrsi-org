import { describe, it, expect } from 'vitest';
import { getSchema } from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import { Table } from '@tiptap/extension-table';
import { TableRow } from '@tiptap/extension-table-row';
import { TableCell } from '@tiptap/extension-table-cell';
import { TableHeader } from '@tiptap/extension-table-header';
import { Node as PMNode } from '@tiptap/pm/model';
import { TableMap } from '@tiptap/pm/tables';
import { docTableHeld, drawnDoc, TABLE_NOT_ROWS_WORDS, TABLE_TOO_LARGE_WORDS } from '../lib/tiptapDrawn';
import { sanitizeTiptapJson, tiptapJsonToSafeHtml, tiptapJsonToSafeHtmlForRead } from '../lib/tiptapValidate';

// =============================================================================
// A row's total span and the table's places are bounded at the save (refused in words) and at the draw (a stored table
// held inside them), so no editor can save a page the editor can never open again. A drawn attribute copy never takes a
// prototype from its attributes.
// =============================================================================

const schema = getSchema([StarterKit, Table, TableRow, TableCell, TableHeader]);
const para = { type: 'paragraph', content: [{ type: 'text', text: 'c' }] };
const cell = (attrs: Record<string, unknown> = {}) => ({ type: 'tableCell', attrs, content: [para] });
const row = (cells: unknown[]) => ({ type: 'tableRow', content: cells });
const tableDoc = (rows: unknown[]) => ({ type: 'doc', content: [{ type: 'table', content: rows }] });

/** The review's page: one row of 2,000 cells at colspan 100 over 1,000 rows of one cell. */
const wideDoc = () => tableDoc([row(Array.from({ length: 2000 }, () => cell({ colspan: 100 }))), ...Array.from({ length: 1000 }, () => row([cell()]))]);

const mapOf = (doc: unknown) => {
    const node = PMNode.fromJSON(schema, doc as Record<string, unknown>);
    return TableMap.get(node.firstChild!);
};

describe('the save', () => {
    it.each(['wikiPage', 'wiki'] as const)('%s refuses a table wider than 100 columns or larger than 100,000 cells, in words', (mode) => {
        expect(() => sanitizeTiptapJson(wideDoc(), mode)).toThrow(TABLE_TOO_LARGE_WORDS);
        // 101 columns in one row
        expect(() => sanitizeTiptapJson(tableDoc([row(Array.from({ length: 101 }, () => cell()))]), mode)).toThrow(TABLE_TOO_LARGE_WORDS);
        // cells held over from rows above count in each row they cover
        const heldOver = tableDoc([row(Array.from({ length: 60 }, () => cell({ rowspan: 2 }))), row(Array.from({ length: 60 }, () => cell()))]);
        expect(() => sanitizeTiptapJson(heldOver, mode)).toThrow(TABLE_TOO_LARGE_WORDS);
        // 100 columns by 1,001 rows is over the places
        const tall = tableDoc(Array.from({ length: 1001 }, (_, i) => row(i === 0 ? [cell({ colspan: 100 })] : [cell()])));
        expect(() => sanitizeTiptapJson(tall, mode)).toThrow(TABLE_TOO_LARGE_WORDS);
    });

    it('keeps a table at its bounds', () => {
        const atBounds = tableDoc([row([cell({ colspan: 60 }), cell({ colspan: 40 })]), row([cell({ rowspan: 2 }), cell({ colspan: 99 })]), row([cell({ colspan: 99 })])]);
        const saved = sanitizeTiptapJson(atBounds, 'wikiPage');
        expect(saved.content[0].content).toHaveLength(3);
        expect(saved.content[0].content[0].content[0].attrs).toEqual({ colspan: 60 });
    });
});

describe('the draw, of a table already stored', () => {
    it('holds the review\'s page inside the bounds, and the editor maps it', () => {
        expect(() => mapOf(drawnDoc(wideDoc()))).not.toThrow();
        const map = mapOf(drawnDoc(wideDoc()));
        expect(map.width).toBe(100);
        expect(map.width * map.height).toBeLessThanOrEqual(100_000);
        const first = (drawnDoc(wideDoc()) as ReturnType<typeof wideDoc>).content[0].content[0] as { content: Array<{ attrs: Record<string, unknown> }> };
        expect(first.content).toHaveLength(1);
        expect(first.content[0].attrs).toEqual({ colspan: 100 });
    });

    it('drops spans down a table held over its bounds and cuts a colwidth to its span', () => {
        const stored = tableDoc([row([cell({ colspan: 70, colwidth: Array(70).fill(10) }), cell({ colspan: 70, rowspan: 3, colwidth: Array(70).fill(20) })]), row([cell()])]);
        const drawn = drawnDoc(stored) as typeof stored;
        const cells = (drawn.content[0].content[0] as { content: Array<{ attrs: Record<string, unknown> }> }).content;
        expect(cells[0].attrs.colspan).toBe(70);
        expect(cells[1].attrs).toEqual({ colspan: 30, colwidth: Array(30).fill(20) });
        expect(() => mapOf(drawn)).not.toThrow();
    });

    it('leaves a table inside its bounds as the same object', () => {
        const fine = tableDoc([row([cell({ colspan: 2 }), cell()]), row([cell(), cell(), cell()])]);
        expect(drawnDoc(fine)).toBe(fine);
    });
});

// Whether the draw held a table, for the editor's notice.
describe('docTableHeld', () => {
    it('answers too-large for a table over its bounds (a span held over included), not-rows for a misshapen one, null for a fitting one', () => {
        expect(docTableHeld(wideDoc())).toBe('too-large');
        expect(docTableHeld(tableDoc([row(Array.from({ length: 60 }, () => cell({ rowspan: 2 }))), row(Array.from({ length: 60 }, () => cell()))]))).toBe('too-large');
        expect(docTableHeld(tableDoc([row([cell(), para])]))).toBe('not-rows');
        expect(docTableHeld(tableDoc([row([cell({ colspan: 60 }), cell({ colspan: 40 })]), row([cell()])]))).toBeNull();
        expect(docTableHeld({ type: 'doc', content: [para] })).toBeNull();
    });
});

// A table holds rows only and a row cells only; the editor's map of anything else is a width that is no number.
describe('a table not laid out as rows of cells', () => {
    const stray = { type: 'paragraph', content: [{ type: 'text', text: 'stray words' }] };
    const rowWithPara = () => tableDoc([row([cell(), stray, cell()]), row([cell(), cell()])]);
    const tableWithPara = () => tableDoc([row([cell(), cell()]), stray, row([cell(), cell()])]);

    it.each(['wikiPage', 'wiki'] as const)('%s: a save refuses a row holding a paragraph and a table holding one, in words', (mode) => {
        expect(() => sanitizeTiptapJson(rowWithPara(), mode)).toThrow(TABLE_NOT_ROWS_WORDS);
        expect(() => sanitizeTiptapJson(tableWithPara(), mode)).toThrow(TABLE_NOT_ROWS_WORDS);
    });

    it('the draw drops the stray child and draws the rest, which the editor maps', () => {
        for (const doc of [rowWithPara(), tableWithPara()]) {
            const drawn = drawnDoc(doc) as ReturnType<typeof tableDoc>;
            const rows = drawn.content[0].content as Array<{ type: string; content: Array<{ type: string }> }>;
            expect(rows.map((r) => [r.type, r.content.map((c) => c.type)])).toEqual([['tableRow', ['tableCell', 'tableCell']], ['tableRow', ['tableCell', 'tableCell']]]);
            const map = mapOf(drawn);
            expect([map.width, map.height]).toEqual([2, 2]);
        }
    });

    it('a read drops it and draws the rest', () => {
        for (const doc of [rowWithPara(), tableWithPara()]) {
            const html = tiptapJsonToSafeHtmlForRead(doc, 'wikiPage');
            expect(html.match(/<td>/g)).toHaveLength(4);
            expect(html.match(/<tr>/g)).toHaveLength(2);
            expect(html).not.toContain('stray words');
        }
    });

    it('a well-formed table passes the save unchanged and draws as the same object', () => {
        const fine = tableDoc([row([cell({ colspan: 2 }), cell()]), row([cell(), cell(), cell()])]);
        const saved = sanitizeTiptapJson(fine, 'wikiPage');
        expect(saved.content[0].content.map((r: { content: unknown[] }) => r.content.length)).toEqual([2, 3]);
        expect(saved.content[0].content[0].content[0].attrs).toEqual({ colspan: 2 });
        expect(drawnDoc(fine)).toBe(fine);
    });
});

// the operator step 1: a merged cell shows on the public page. The span written is the save's own bounded number, never the
// stored value.
describe('the HTML a public page draws', () => {
    const cellsOf = (html: string) => html.match(/<t[dh][^>]*>/g);
    const header = (attrs: Record<string, unknown>) => ({ type: 'tableHeader', attrs, content: [para] });

    it('writes a span over one on a cell and on a header, and nothing for one or none', () => {
        const html = tiptapJsonToSafeHtml(tableDoc([
            row([header({ colspan: 2 }), header({ colspan: 1, rowspan: 1 })]),
            row([cell({ rowspan: 2 }), cell({ colspan: 1 }), cell()]),
            row([cell({ colspan: 2, rowspan: 1, colwidth: [120, 80] })]),
        ]), 'blog');
        expect(cellsOf(html)).toEqual(['<th colspan="2">', '<th>', '<td rowspan="2">', '<td>', '<td>', '<td colspan="2">']);
        expect(cellsOf(tiptapJsonToSafeHtml(tableDoc([row([cell({ colspan: 2, rowspan: 3 })])]), 'blog'))).toEqual(['<td colspan="2" rowspan="3">']);
    });

    it.each<unknown>([
        '2" onclick="x', '2>', '<b>', ' 2', '2.5', '-2', '1e3', '0x2', '', 1.5, 0, -1, -1e9, NaN, Infinity, true, [2], ['2'], { valueOf: 2 }, {}, null, undefined,
    ])('writes no span for a value that is not a whole number (%j)', (value) => {
        for (const key of ['colspan', 'rowspan']) {
            expect(cellsOf(tiptapJsonToSafeHtml(tableDoc([row([cell({ [key]: value })])]), 'blog'))).toEqual(['<td>']);
        }
    });

    it('holds a huge span to its bound, and reads digits as their number', () => {
        expect(cellsOf(tiptapJsonToSafeHtml(tableDoc([row([cell({ colspan: 1e9 })])]), 'blog'))).toEqual(['<td colspan="100">']);
        expect(cellsOf(tiptapJsonToSafeHtml(tableDoc([row([cell({ rowspan: '99999' })])]), 'blog'))).toEqual(['<td rowspan="1000">']);
        expect(cellsOf(tiptapJsonToSafeHtml(tableDoc([row([cell({ colspan: '02' })])]), 'blog'))).toEqual(['<td colspan="2">']);
        // a stored table over its bounds is held for the read, its spans with it
        const held = cellsOf(tiptapJsonToSafeHtmlForRead(wideDoc(), 'blog'))!;
        expect(held[0]).toBe('<td colspan="100">');
        expect(held.slice(1).every((c) => c === '<td>')).toBe(true);
    });

    it('takes nothing from a prototype key, and no other key of a cell', () => {
        const attrs = JSON.parse('{"__proto__":{"colspan":7},"constructor":{"rowspan":7},"style":"color:red","onclick":"x","class":"y"}') as Record<string, unknown>;
        expect(cellsOf(tiptapJsonToSafeHtml(tableDoc([row([cell(attrs)])]), 'blog'))).toEqual(['<td>']);
    });
});

describe('a drawn attribute copy', () => {
    it.each([2, 1e9])('never takes a prototype from its attributes (colspan %s)', (colspan) => {
        const attrs = JSON.parse(`{"__proto__":{"href":"javascript:x","colspan":7},"colspan":${colspan}}`) as Record<string, unknown>;
        const doc = { type: 'doc', content: [{ type: 'table', content: [{ type: 'tableRow', content: [{ type: 'tableCell', attrs, content: [para] }] }] }] };
        const held = (drawnDoc(doc) as typeof doc).content[0].content[0].content[0].attrs as Record<string, unknown>;
        expect(Object.getPrototypeOf(held)).toBe(Object.prototype);
        expect(Object.prototype.hasOwnProperty.call(held, '__proto__')).toBe(false);
        expect('href' in held).toBe(false);
        expect(held.colspan).toBe(Math.min(colspan, 100));
        expect((Object.assign({}, held) as Record<string, unknown>).href).toBeUndefined();
    });

    it('drops constructor and prototype keys too', () => {
        const attrs = JSON.parse('{"constructor":{"x":1},"prototype":{"y":2},"language":"ts"}') as Record<string, unknown>;
        const held = (drawnDoc({ type: 'codeBlock', attrs }) as { attrs: Record<string, unknown> }).attrs;
        expect(Object.keys(held)).toEqual(['language']);
    });
});
