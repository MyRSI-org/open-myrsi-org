// How many statements a fake PostgREST client holds at once. Every builder a chain returns is watched: a statement is in
// flight from its `then` to its answer (the pattern searchAdvisory.test.ts began with).

type Builder = Record<string, unknown>;
type FakeClient = { from: (t: string) => unknown };

export interface StatementWatch {
    /** The most statements in flight at once since the last reset. */
    most(): number;
    reset(): void;
}

export function watchStatements(client: FakeClient): StatementWatch {
    let inFlight = 0;
    let most = 0;
    const from = client.from.bind(client);
    const watch = (b: Builder): Builder => new Proxy(b, {
        get(target, prop) {
            if (prop !== 'then') {
                const v = target[prop as string];
                return typeof v === 'function'
                    ? (...args: unknown[]) => { const r = (v as (...x: unknown[]) => unknown)(...args); return r && typeof r === 'object' ? watch(r as Builder) : r; }
                    : v;
            }
            return (onF: (v: unknown) => unknown, onR?: (e: unknown) => unknown) => {
                inFlight++;
                most = Math.max(most, inFlight);
                return (target.then as (f: (v: unknown) => unknown, r?: (e: unknown) => unknown) => Promise<unknown>)(
                    (v) => { inFlight--; return onF(v); },
                    (e) => { inFlight--; if (onR) return onR(e); throw e; },
                );
            };
        },
    });
    (client as { from: unknown }).from = (t: string) => watch(from(t) as Builder);
    return { most: () => most, reset: () => { most = 0; } };
}
