// A fake PostgREST client whose statements can be let through a wave at a time. While `inWaves` runs, every statement
// waits at its `then` until everything that can be sent has been; then all that is in flight is answered together. So a
// wave is one round trip, and what a read sends together shares one. A statement `late` names (its table and which read of
// it this is, from 1) is answered only when nothing else can go on without it.

type Builder = Record<string, unknown>;
interface Waiting { table: string; n: number; go: () => void }
interface Gate { waiting: Waiting[]; asked: Map<string, number> }

const state: { gate: Gate | null } = { gate: null };

/** The client's `from`, every builder a chain returns held at its `then` (straight through when no waves are running). */
export function heldFrom(from: (table: string) => unknown): (table: string) => unknown {
    const held = (b: Builder, table: string): unknown => new Proxy(b, {
        get(target, prop) {
            const v = target[prop as string];
            if (prop !== 'then') {
                return typeof v === 'function'
                    ? (...args: unknown[]) => { const r = (v as (...x: unknown[]) => unknown)(...args); return r && typeof r === 'object' ? held(r as Builder, table) : r; }
                    : v;
            }
            return (onF: (x: unknown) => unknown, onR?: (e: unknown) => unknown) => {
                const answer = () => (v as (f: typeof onF, r?: typeof onR) => Promise<unknown>).call(target, onF, onR);
                const gate = state.gate;
                if (!gate) return answer();
                const n = (gate.asked.get(table) ?? 0) + 1;
                gate.asked.set(table, n);
                return new Promise<void>((open) => gate.waiting.push({ table, n, go: open })).then(answer);
            };
        },
    });
    return (table) => held(from(table) as Builder, table);
}

/** Run it a wave at a time: the answer, and the tables of each wave (sorted). */
export async function inWaves<T>(run: () => Promise<T>, late: (w: { table: string; n: number }) => boolean = () => false): Promise<{ answer: T; waves: string[][] }> {
    const gate: Gate = { waiting: [], asked: new Map() };
    state.gate = gate;
    const waves: string[][] = [];
    let settled = false;
    const p = run().finally(() => { settled = true; });
    p.catch(() => undefined);
    try {
        while (!settled) {
            for (let i = 0; i < 3; i++) await new Promise((r) => setImmediate(r));
            if (settled || gate.waiting.length === 0) continue;
            const soon = gate.waiting.filter((w) => !late(w));
            const now = soon.length > 0 ? soon : gate.waiting;
            gate.waiting = gate.waiting.filter((w) => !now.includes(w));
            waves.push(now.map((w) => w.table).sort());
            for (const w of now) w.go();
        }
    } finally {
        state.gate = null;
    }
    return { answer: await p, waves };
}

/** The first wave holding this table (-1: never read). */
export const waveOf = (waves: string[][], table: string): number => waves.findIndex((w) => w.includes(table));
/** The last wave holding this table (-1: never read). */
export const lastWaveOf = (waves: string[][], table: string): number => waves.reduce((at, w, i) => (w.includes(table) ? i : at), -1);
/** How many statements read this table. */
export const countOf = (waves: string[][], table: string): number => waves.flat().filter((t) => t === table).length;
