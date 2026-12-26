// The attributes of a stored document that reach a reader's own style, class or layout, each held to its shape. One rule, read
// by the write boundary (lib/tiptapValidate.ts sanitizeAttrs) and by the renderer (components/views/wiki/WikiEditor.tsx and its
// IframeExtension), so a document saved before the rule draws as one saved after it. Import-free and shared.
//
// Why each is here:
//   an embed's width and height go into a style attribute: a free string there is any CSS at all, drawn for every reader;
//   a code block's language goes into a class attribute: with a space in it, any class of ours (a fixed layer over the page);
//   a cell's column widths are added up into the table's style, and its spans are loops the reader's browser runs.

/** An embed's bounds: pixels for each side, and the share of its column it may take. */
const EMBED_PX = { width: { min: 100, max: 1600 }, height: { min: 60, max: 1600 } } as const;
const EMBED_PERCENT = { min: 10, max: 100 } as const;
const LENGTH_RE = /^(\d{1,6}(?:\.\d{1,3})?)\s*(px|%)?$/;

const within = (n: number, min: number, max: number): number => Math.min(Math.max(n, min), max);

/** An embed's side as CSS may have it: a number with px or %, inside its bounds; null for anything that is not one. A bare number is pixels. */
export function embedLength(side: 'width' | 'height', raw: unknown): string | null {
    const m = typeof raw === 'number' ? LENGTH_RE.exec(String(raw)) : typeof raw === 'string' ? LENGTH_RE.exec(raw.trim()) : null;
    if (!m) return null;
    const n = Number(m[1]);
    return m[2] === '%'
        ? `${within(n, EMBED_PERCENT.min, EMBED_PERCENT.max)}%`
        : `${within(Math.round(n), EMBED_PX[side].min, EMBED_PX[side].max)}px`;
}

/** A whole number in its bounds, whether stored as a number or its digits; null for anything else. */
function wholeWithin(raw: unknown, min: number, max: number): number | null {
    const n = typeof raw === 'number' ? raw : typeof raw === 'string' && /^\d{1,9}$/.test(raw) ? Number(raw) : NaN;
    return Number.isInteger(n) && n >= 1 ? within(n, min, max) : null;
}

const LANGUAGE_RE = /^[A-Za-z0-9][A-Za-z0-9+#._-]{0,31}$/;
const COLSPAN_MAX = 100;
const ROWSPAN_MAX = 1000;
const COLWIDTH_MAX = 2000;

/** A cell's column widths: a number of pixels each (a dragged one may be a fraction), or none for a column left to its own width. */
function columnWidths(raw: unknown): (number | null)[] | null {
    if (!Array.isArray(raw) || raw.length === 0 || raw.length > COLSPAN_MAX) return null;
    const out: (number | null)[] = [];
    for (const w of raw as unknown[]) {
        if (w === null || w === 0) { out.push(w); continue; }
        const kept = wholeWithin(typeof w === 'number' && w > 0 ? Math.ceil(w) : w, 1, COLWIDTH_MAX);
        if (kept === null) return null;
        out.push(kept);
    }
    return out;
}

const colspan = (v: unknown) => wholeWithin(v, 1, COLSPAN_MAX);
const rowspan = (v: unknown) => wholeWithin(v, 1, ROWSPAN_MAX);

const DRAWN: ReadonlyMap<string, (value: unknown) => unknown> = new Map<string, (value: unknown) => unknown>([
    ['iframe.width', (v) => embedLength('width', v)],
    ['iframe.height', (v) => embedLength('height', v)],
    ['youtube.width', (v) => wholeWithin(v, EMBED_PX.width.min, EMBED_PX.width.max)],
    ['youtube.height', (v) => wholeWithin(v, EMBED_PX.height.min, EMBED_PX.height.max)],
    ['codeBlock.language', (v) => (typeof v === 'string' && LANGUAGE_RE.test(v) ? v : null)],
    ['tableCell.colspan', colspan], ['tableCell.rowspan', rowspan], ['tableCell.colwidth', columnWidths],
    ['tableHeader.colspan', colspan], ['tableHeader.rowspan', rowspan], ['tableHeader.colwidth', columnWidths],
]);

/** An attribute's value as it may be stored and drawn: itself where no rule names it, null where its rule refuses it. */
export function drawnAttr(type: string, key: string, value: unknown): unknown {
    const rule = DRAWN.get(`${type}.${key}`);
    return rule ? rule(value) : value;
}

type Node = { type?: unknown; attrs?: Record<string, unknown> | null; content?: unknown };

/**
 * A table's bounds. The editor builds a map of every place in a table (its columns times its rows) before it draws one, so a
 * cell's own span cap is not enough: 2,000 cells at colspan 100 in one row is a map no browser can build, and the page could
 * never be opened in the editor again. A row may span this many columns in all (a cell held over from a row above counts in
 * each row it covers), and the table this many places.
 */
export const TABLE_COLUMNS_MAX = COLSPAN_MAX;
export const TABLE_PLACES_MAX = 100_000;
export const TABLE_TOO_LARGE_WORDS = 'This table is too large. A table may be at most 100 columns wide and hold at most 100,000 cells.';
/** A table holding something that is not a row, or a row holding something that is not a cell: the editor cannot map it. */
export const TABLE_NOT_ROWS_WORDS = 'This table is not laid out as rows of cells.';

const CELL_TYPES: ReadonlySet<string> = new Set(['tableCell', 'tableHeader']);
const isNode = (v: unknown): v is Node => !!v && typeof v === 'object';
const isAttrs = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object';
const childrenOf = (v: unknown): unknown[] => (isNode(v) && Array.isArray(v.content) ? (v.content as unknown[]) : []);

/** A cell's spans as the editor reads them: held to their rules, 1 where there is none. */
function spansOf(cell: unknown): { colspan: number; rowspan: number } {
    if (!isNode(cell) || typeof cell.type !== 'string' || !CELL_TYPES.has(cell.type) || !isAttrs(cell.attrs)) return { colspan: 1, rowspan: 1 };
    return { colspan: colspan(cell.attrs.colspan) ?? 1, rowspan: rowspan(cell.attrs.rowspan) ?? 1 };
}

/** The table's width as the editor works it out (the widest row, cells held over from rows above included) and its rows. */
function gridOf(rows: unknown[]): { width: number; height: number } {
    const height = rows.length;
    const carry = new Array<number>(height + 1).fill(0);
    let width = 0;
    let carried = 0;
    rows.forEach((row, r) => {
        carried += carry[r];
        let w = carried;
        for (const cell of childrenOf(row)) {
            const { colspan: across, rowspan: down } = spansOf(cell);
            w += across;
            if (down > 1 && r + 1 < height) {
                carry[r + 1] += across;
                carry[Math.min(r + down, height)] -= across;
            }
        }
        width = Math.max(width, w);
    });
    return { width, height };
}

/**
 * Whether a table holds rows only and each row cells only (tableCell or tableHeader). The editor's map of a table reads every
 * child of a row as a cell: a paragraph straight in a row maps to a width that is no number. The write boundary refuses any
 * other child in TABLE_NOT_ROWS_WORDS; the draw, a read and an import drop it (shapedRows).
 */
export function tableShaped(rows: unknown[]): boolean {
    return rows.every((row) => isNode(row) && row.type === 'tableRow'
        && childrenOf(row).every((cell) => isNode(cell) && typeof cell.type === 'string' && CELL_TYPES.has(cell.type)));
}

/** A table's rows with every child that is not a row dropped, and every child of a row that is not a cell. */
export function shapedRows(rows: unknown[]): unknown[] {
    return rows.filter((row): row is Node => isNode(row) && row.type === 'tableRow').map((row) => {
        const cells = childrenOf(row);
        const kept = cells.filter((cell) => isNode(cell) && typeof cell.type === 'string' && CELL_TYPES.has(cell.type));
        return kept.length === cells.length ? row : { ...row, content: kept };
    });
}

/** Whether a table's rows fit its bounds: the write boundary refuses one that does not, in TABLE_TOO_LARGE_WORDS. */
export function tableFits(rows: unknown[]): boolean {
    const { width, height } = gridOf(rows);
    return width <= TABLE_COLUMNS_MAX && width * height <= TABLE_PLACES_MAX;
}

/**
 * A table already stored over its bounds, held inside them for the draw (and for a read or an import, lib/tiptapValidate.ts): no
 * cell spans rows, a row keeps its cells up to the column bound (the last one's span cut to the room left), and the table keeps
 * the rows its places allow.
 */
export function heldRows(rows: unknown[]): unknown[] {
    let width = 1;
    const out = rows.map((row): unknown => {
        if (!isNode(row) || !Array.isArray(row.content)) return row;
        let used = 0;
        const cells: unknown[] = [];
        for (const cell of row.content as unknown[]) {
            if (used >= TABLE_COLUMNS_MAX) break;
            const span = Math.min(spansOf(cell).colspan, TABLE_COLUMNS_MAX - used);
            used += span;
            if (!isNode(cell) || typeof cell.type !== 'string' || !CELL_TYPES.has(cell.type) || !isAttrs(cell.attrs)) { cells.push(cell); continue; }
            const attrs: Record<string, unknown> = { ...cell.attrs, colspan: span };
            delete attrs.rowspan;
            if (Array.isArray(attrs.colwidth)) attrs.colwidth = (attrs.colwidth as unknown[]).slice(0, span);
            cells.push({ ...cell, attrs });
        }
        width = Math.max(width, used);
        return { ...row, content: cells };
    });
    return out.slice(0, Math.floor(TABLE_PLACES_MAX / width));
}

const same = (a: unknown, b: unknown): boolean =>
    a === b || (Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((v, i) => v === b[i]));

/** Keys that set a copy's prototype or reach its constructor when written: never copied, and their presence makes a copy. */
const UNSAFE_KEYS: ReadonlySet<string> = new Set(['__proto__', 'constructor', 'prototype']);

function drawnAttrs(type: string, attrs: Record<string, unknown>): Record<string, unknown> {
    const held: Record<string, unknown> = {};
    let changed = false;
    for (const [key, value] of Object.entries(attrs)) {
        if (UNSAFE_KEYS.has(key)) { changed = true; continue; }
        const kept = value === null || value === undefined ? value : drawnAttr(type, key, value);
        if (same(kept, value)) { held[key] = value; continue; }
        changed = true;
        if (kept !== null) held[key] = kept;
    }
    return changed ? held : attrs;
}

/**
 * Whether drawing a stored document holds one of its tables, and how: 'too-large' for one over its bounds (cut by heldRows), else
 * 'not-rows' for one not laid out as rows of cells (cut by shapedRows); null when nothing is held. The editor says so, since a save
 * of what it shows keeps the cut (components/views/wiki/WikiEditor.tsx).
 */
export type TableHold = 'too-large' | 'not-rows';
export function docTableHeld(doc: unknown): TableHold | null {
    if (!isNode(doc)) return null;
    const content = childrenOf(doc);
    let found: TableHold | null = null;
    if (doc.type === 'table') {
        if (!tableFits(tableShaped(content) ? content : shapedRows(content))) return 'too-large';
        if (!tableShaped(content)) found = 'not-rows';
    }
    for (const child of content) {
        const held = docTableHeld(child);
        if (held === 'too-large') return held;
        found = found ?? held;
    }
    return found;
}

/**
 * A stored document as a reader's browser may draw it: every attribute above held to its rule, a refused one left out (the
 * extension's own default draws), and a table over its bounds held inside them. The same object comes back where nothing needed holding, so an unchanged document is not a
 * new one.
 */
export function drawnDoc<T>(doc: T): T {
    if (!doc || typeof doc !== 'object') return doc;
    const node = doc as Node;
    const attrs = typeof node.type === 'string' && node.attrs && typeof node.attrs === 'object' ? drawnAttrs(node.type, node.attrs) : node.attrs;
    let content = node.content;
    if (Array.isArray(content)) {
        const was = content as unknown[];
        const kept = was.map((child) => drawnDoc(child));
        if (kept.some((child, i) => child !== was[i])) content = kept;
        if (node.type === 'table' && !tableShaped(content as unknown[])) content = shapedRows(content as unknown[]);
        if (node.type === 'table' && !tableFits(content as unknown[])) content = heldRows(content as unknown[]);
    }
    if (attrs === node.attrs && content === node.content) return doc;
    return { ...doc, ...(attrs === node.attrs ? {} : { attrs }), ...(content === node.content ? {} : { content }) };
}
