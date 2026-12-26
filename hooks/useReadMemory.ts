import { createContext, useCallback, useContext, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { READ_MEMORY_MS, heardByStaffAlone, type ReadMemory, type ReadTicket, type RememberAsk, type Remembered } from '../lib/readMemory';

/** The tab's read memory and whose it is now (contexts/ReadMemoryProvider.tsx). Outside the provider nothing is remembered. */
export interface ReadMemoryValue {
    memory: ReadMemory;
    scope: string | null;
    /** Whether this viewer's live stream carries the staff signals (lib/liveWire.ts joinsStaffChannel, by the Client role id):
     *  a query moved by staff signals alone is not remembered for a viewer whose stream does not. */
    staff: boolean;
}

export const ReadMemoryContext = createContext<ReadMemoryValue | null>(null);

/** How long past its five minutes an answer's timer fires, so a clock read a little early still finds it aged. */
const AGED_BY_MS = 100;

/** A read's state is the answer its page came back to: drawn as Refreshing, its read still out. */
export const isRemembered = (state: { status: string; remembered?: true } | null): boolean => state !== null && state.status === 'ok' && state.remembered === true;

export interface MemoryOf<T> {
    /**
     * What the page opens on, decided once as it mounts: the last accepted answer of exactly this read, or null. Null again, for
     * good, the moment the scope is no longer the one it was recalled under or anything forgets that answer (a signal, an act, a
     * refusal, five minutes): what leaves the memory leaves the screen.
     */
    recalled: Remembered<T> | null;
    /** The read goes out. */
    began: () => ReadTicket | null;
    /** The page accepted its answer. */
    kept: (ticket: ReadTicket | null, data: T) => void;
    /** It failed, or answered what the page refuses. */
    failed: (ticket: ReadTicket | null, error: unknown) => void;
}

/**
 * One read's place in the memory (lib/readMemory.ts), for the hooks that read. `ask` null (a query not ruled in) remembers
 * nothing; `opens` false (a screen that draws no mark) keeps and forgets the answer and never opens on it. Call it before the
 * effect that reads: `began` uses the ask of the same commit.
 */
export function useMemoryOf<T>(asked: RememberAsk | null, opens = true): MemoryOf<T> {
    const context = useContext(ReadMemoryContext);
    // A query whose forgetting this viewer cannot hear has no place: nothing recalled, nothing kept.
    const ask = asked && context && (context.staff || !heardByStaffAlone(asked.query)) ? asked : null;
    const scope = context?.scope ?? null;
    const [opened] = useState(() => {
        const answer = opens && context && scope !== null && ask ? context.memory.recall(scope, ask) as Remembered<T> | null : null;
        return { scope, held: answer && context && ask ? { memory: context.memory, ask, answer } : null };
    });
    const { held } = opened;
    const watch = useCallback((moved: () => void) => {
        if (!held) return () => undefined;
        const stop = held.memory.subscribe(moved);
        const timer = setTimeout(moved, held.answer.at + READ_MEMORY_MS - Date.now() + AGED_BY_MS);
        return () => {
            stop();
            clearTimeout(timer);
        };
    }, [held]);
    const standing = () => held !== null && held.memory.stands(held.ask, held.answer);
    const stands = useSyncExternalStore(watch, standing, standing);
    const now = useRef({ context, ask });
    useEffect(() => { now.current = { context, ask }; });

    const began = useCallback((): ReadTicket | null => {
        const { context: c, ask: a } = now.current;
        return c && c.scope !== null && a ? c.memory.began(c.scope, a) : null;
    }, []);
    const kept = useCallback((ticket: ReadTicket | null, data: T) => {
        const c = now.current.context;
        if (ticket && c && c.scope === ticket.scope) c.memory.keep(ticket, data);
    }, []);
    const failed = useCallback((ticket: ReadTicket | null, error: unknown) => { if (ticket) now.current.context?.memory.failed(ticket, error); }, []);
    return { recalled: held !== null && stands && opened.scope === scope ? held.answer : null, began, kept, failed };
}
