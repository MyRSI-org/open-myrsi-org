// A small PostgREST stand-in for the Discord worker's voice rows and the board's Discord read: the filters lib/db/commsDiscord.ts uses (and the
// link writers' updates), applied to in-memory rows, so a dropped condition is a row written or read. Nothing reaches a database.

export type Row = Record<string, unknown>;

export interface VoiceDb {
    tables: Record<string, Row[]>;
    /** Every read and write, by table and verb, in order. */
    calls: Array<{ table: string; verb: 'select' | 'delete' | 'upsert' | 'update'; rows?: number }>;
    /** A table whose next call fails (a Postgrest-shaped error). */
    failing: Set<string>;
    client: { from(table: string): unknown };
}

export function makeVoiceDb(): VoiceDb {
    const db: VoiceDb = {
        tables: { comms_nets: [], users: [], comms_discord_voice: [], comms_discord_links: [] },
        calls: [],
        failing: new Set(),
        client: { from: (table: string) => builder(table) },
    };
    const rows = (t: string): Row[] => (db.tables[t] ||= []);

    function builder(table: string) {
        const preds: Array<(r: Row) => boolean> = [];
        let verb: 'select' | 'delete' | 'upsert' | 'update' = 'select';
        let cols: string[] | null = null;
        let upserts: Row[] = [];
        let patch: Row = {};
        let conflict: string[] = [];
        let limit = Infinity;
        let single = false;
        /** `{ count: 'exact' }` on the select: the read answers the count of every row its filters match beside its rows. */
        let counted = false;
        const orders: Array<{ col: string; asc: boolean }> = [];
        const b: Record<string, unknown> = {
            select: (c: string, o?: { count?: string }) => { cols = c.split(',').map((s) => s.trim()); counted = o?.count === 'exact'; return b; },
            delete: () => { verb = 'delete'; return b; },
            update: (p: Row) => { verb = 'update'; patch = p; return b; },
            upsert: (r: Row[], opts: { onConflict: string }) => { verb = 'upsert'; upserts = r; conflict = opts.onConflict.split(','); return b; },
            eq: (k: string, v: unknown) => { preds.push((r) => r[k] === v); return b; },
            in: (k: string, vs: unknown[]) => { preds.push((r) => vs.includes(r[k])); return b; },
            is: (k: string, v: unknown) => { preds.push((r) => (r[k] ?? null) === v); return b; },
            not: (k: string, op: string, v: unknown) => {
                if (op !== 'is' || v !== null) throw new Error(`voice fake: not(${k}, ${op})`);
                preds.push((r) => (r[k] ?? null) !== null);
                return b;
            },
            gt: (k: string, v: string) => { preds.push((r) => String(r[k]) > v); return b; },
            order: (col: string, o?: { ascending?: boolean }) => { orders.push({ col, asc: o?.ascending !== false }); return b; },
            limit: (n: number) => { limit = n; return b; },
            maybeSingle: () => { single = true; return b; },
            then: (resolve: (v: unknown) => unknown, reject?: (e: unknown) => unknown) => {
                try {
                    db.calls.push({ table, verb });
                    if (db.failing.has(table)) {
                        db.failing.delete(table);
                        return resolve({ data: null, error: { code: 'XX000', message: 'secret text' } });
                    }
                    if (verb === 'upsert') {
                        for (const u of upserts) {
                            const at = rows(table).findIndex((r) => conflict.every((k) => r[k] === u[k]));
                            if (at >= 0) rows(table)[at] = { ...rows(table)[at], ...u };
                            else rows(table).push({ ...u });
                        }
                        return resolve({ data: null, error: null });
                    }
                    let hit = rows(table).filter((r) => preds.every((p) => p(r)));
                    if (verb === 'delete') {
                        db.tables[table] = rows(table).filter((r) => !hit.includes(r));
                        return resolve({ data: null, error: null });
                    }
                    if (verb === 'update') {
                        for (const r of hit) Object.assign(r, patch);
                        db.calls[db.calls.length - 1].rows = hit.length;
                        // `.update().select(cols)` returns the rows it moved; a bare update returns none.
                        return resolve({ data: cols ? hit.map((r) => Object.fromEntries(cols!.map((c) => [c, r[c] ?? null]))) : null, error: null });
                    }
                    for (const o of [...orders].reverse()) hit = [...hit].sort((a, b2) => (String(a[o.col]) < String(b2[o.col]) ? -1 : String(a[o.col]) > String(b2[o.col]) ? 1 : 0) * (o.asc ? 1 : -1));
                    const count = counted ? hit.length : null;
                    hit = hit.slice(0, limit);
                    db.calls[db.calls.length - 1].rows = hit.length;
                    const project = (r: Row): Row => (cols ? Object.fromEntries(cols.map((c) => [c, r[c] ?? null])) : { ...r });
                    if (single) return resolve({ data: hit.length > 0 ? project(hit[0]) : null, error: null, count });
                    return resolve({ data: hit.map(project), error: null, count });
                } catch (e) {
                    return reject ? reject(e) : Promise.reject(e);
                }
            },
        };
        return b;
    }
    return db;
}
