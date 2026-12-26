// Two additions, both on the client side so the shared store itself is untouched.
//   - `.not(col, 'is', null)`: the conclude path's "only members still on a radio channel"
//     filter, modelled as `neq(col, null)` (the store's neq already means "not null and not
//     equal"). Any other `.not()` throws, so a new use cannot pass by accident.
//   - PostgREST embeds: a select token `alias:table!fk(cols)` comes back under `alias`. A test
//     seeds the embedded value under the full token (the store projects by token), and this
//     renames it on the way out, exactly as PostgREST names an aliased embed.
import type { RowStore } from './upliftRowStore';

type Builder = Record<string, unknown> & {
    neq: (col: string, val: unknown) => Builder;
    single: () => Promise<{ data: unknown; error: unknown }>;
    maybeSingle: () => Promise<{ data: unknown; error: unknown }>;
    then: (onF: (v: unknown) => unknown, onR?: (e: unknown) => unknown) => Promise<unknown>;
};

const aliasEmbeds = (row: unknown): unknown => {
    if (!row || typeof row !== 'object' || Array.isArray(row)) return row;
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(row as Record<string, unknown>)) {
        const m = /^(\w+):/.exec(k);
        out[m ? m[1] : k] = v;
    }
    return out;
};

const fixResult = (r: unknown): unknown => {
    if (!r || typeof r !== 'object') return r;
    const res = r as { data?: unknown };
    const data = Array.isArray(res.data) ? res.data.map(aliasEmbeds) : aliasEmbeds(res.data);
    return { ...res, data };
};

export function opsClient(store: RowStore): { from: (t: string) => unknown } {
    return {
        from: (table: string) => {
            const b = (store.client as unknown as { from: (t: string) => Builder }).from(table);
            b.not = (col: string, op: string, val: unknown) => {
                if (op !== 'is' || val !== null) throw new Error(`ops row store: unmodelled not(${col}, ${op})`);
                return b.neq(col, null);
            };
            const single = b.single;
            const maybeSingle = b.maybeSingle;
            const then = b.then;
            b.single = () => single().then((r) => fixResult(r) as { data: unknown; error: unknown });
            b.maybeSingle = () => maybeSingle().then((r) => fixResult(r) as { data: unknown; error: unknown });
            b.then = (onF, onR) => then((v: unknown) => fixResult(v)).then(onF, onR);
            return b;
        },
    };
}
