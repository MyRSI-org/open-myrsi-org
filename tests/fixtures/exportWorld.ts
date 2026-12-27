// An org in memory for the export's own tests: a client that answers as PostgREST and Storage do for what the export asks. Rows
// carry their embeds as columns (a dotted filter reads into them). It cuts a read at 1,000 rows without a word, orders by the
// columns asked, and refuses what it does not know.
import { parseOr } from './govReadsDb';

export type Row = Record<string, unknown>;
interface Asked { table: string; columns: string; filters: string[] }

const at = (row: Row, path: string): unknown => path.split('.').reduce<unknown>((v, k) => (v && typeof v === 'object' ? (v as Row)[k] : undefined), row);
const none = (v: unknown): boolean => v === null || v === undefined || (Array.isArray(v) && v.length === 0);
const order = (a: unknown, b: unknown): number => (none(a) ? (none(b) ? 0 : 1) : none(b) ? -1 : typeof a === 'number' ? a - Number(b) : String(a) < String(b) ? -1 : String(a) > String(b) ? 1 : 0);

export interface ExportWorld {
    tables: Record<string, Row[]>;
    /** Stored objects, `<bucket>/<key>`: bytes, or an error to answer with. */
    objects: Record<string, Buffer | { status: number }>;
    asked: Asked[];
    downloads: string[];
    /** Runs before a read of a table is answered. */
    onRead: ((table: string) => void) | null;
    failing: Set<string>;
    /** Fails one read and not another of the same table: by the columns it asks for. */
    failOn: ((table: string, columns: string) => boolean) | null;
    /** The most rows an answer holds, said to nobody. */
    cap: number;
    client: unknown;
}

export function makeExportWorld(): ExportWorld {
    const w: ExportWorld = { tables: {}, objects: {}, asked: [], downloads: [], onRead: null, failing: new Set(), failOn: null, cap: 1000, client: null };
    const read = (table: string) => {
        const said: Asked = { table, columns: '', filters: [] };
        const preds: Array<(r: Row) => boolean> = [];
        const by: string[] = [];
        let head = false;
        let from = 0;
        let to = 999;
        const add = (word: string, p: (r: Row) => boolean) => { said.filters.push(word); preds.push(p); return b; };
        const run = () => {
            w.asked.push(said);
            w.onRead?.(table);
            if (w.failing.has(table) || w.failOn?.(table, said.columns)) return { data: null, count: null, error: { code: 'XX000', message: 'relation "secret_name" is down' } };
            const rows = (w.tables[table] ?? []).filter((r) => preds.every((p) => p(r)))
                .sort((x, y) => by.reduce((d, c) => d || order(x[c], y[c]), 0));
            return head ? { data: null, count: rows.length, error: null } : { data: structuredClone(rows.slice(from, Math.min(to + 1, from + w.cap))), count: null, error: null };
        };
        const b = {
            select: (cols: string, o?: { head?: boolean }) => { if (/(^|[\s,(])\*/.test(cols)) throw new Error('a wildcard'); said.columns = cols; head = o?.head === true; return b; },
            eq: (c: string, v: unknown) => add(`eq ${c}`, (r) => at(r, c) === v),
            neq: (c: string, v: unknown) => add(`neq ${c}`, (r) => String(at(r, c)) !== String(v)),
            gt: (c: string, v: unknown) => add(`gt ${c}`, (r) => order(at(r, c), v) > 0),
            lte: (c: string, v: unknown) => add(`lte ${c}`, (r) => order(at(r, c), v) <= 0),
            in: (c: string, v: readonly unknown[]) => add(`in ${c}`, (r) => v.includes(at(r, c))),
            is: (c: string, v: null) => add(`is ${c}`, (r) => (v === null ? none(at(r, c)) : at(r, c) === v)),
            not: (c: string, op: string, v: unknown) => { if (op !== 'is' || v !== null) throw new Error(`not ${op}`); return add(`not ${c}`, (r) => !none(at(r, c))); },
            or: (tree: string) => add(`or ${tree}`, parseOr(tree)),
            order: (c: string) => { by.push(c); return b; },
            range: (x: number, y: number) => { from = x; to = y; return b; },
            limit: (n: number) => { to = n - 1; return b; },
            maybeSingle: async () => { const a = run(); return { ...a, data: a.data?.[0] ?? null }; },
            then: (ok: (v: unknown) => unknown, no?: (e: unknown) => unknown) => Promise.resolve().then(run).then(ok, no),
        };
        return b;
    };
    w.client = {
        from: read,
        storage: {
            from: (bucket: string) => ({
                download: async (key: string) => {
                    w.downloads.push(`${bucket}/${key}`);
                    const held = w.objects[`${bucket}/${key}`];
                    if (!held) return { data: null, error: { status: 400, statusCode: '404', message: 'Object not found' } };
                    if (!Buffer.isBuffer(held)) return { data: null, error: held };
                    return { data: { size: held.length, arrayBuffer: async () => Uint8Array.from(held).buffer }, error: null };
                },
            }),
        },
    };
    return w;
}

/** Bytes that begin as a webp does. */
export function webp(size = 60, fill = 7): Buffer {
    const b = Buffer.alloc(Math.max(size, 16), fill);
    b.write('RIFF', 0, 'latin1');
    b.writeUInt32LE(b.length - 8, 4);
    b.write('WEBPVP8 ', 8, 'latin1');
    return b;
}
