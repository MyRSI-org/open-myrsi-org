import { useCallback, useRef, useState } from 'react';
import apiService from '../../../../services/apiService';
import type { HydratedOperation } from '../../../../types';

/** The most a read asks for (the server's own ceiling, lib/db/opsPast.ts OPS_PAST_PAGE). */
export const PAST_READ_MOST = 250;
/** Reads one press may make before it stops: enough to step past rows Past already holds or a place gone, never a loop. */
const READS_A_PRESS = 4;

/**
 * What the server last said follows the rows read: `unknown` before the first read; `more` a further operation the viewer
 * reads exists (the cursor); `end` the server vouched that nothing older is theirs to read; `unsure` it could not tell
 * ("Could not tell if there are more"), with no way on.
 */
export type PastEnd = 'unknown' | 'more' | 'end' | 'unsure';

export interface PastOperations {
    /** The older operations read so far, in the server's order, each once. */
    rows: readonly HydratedOperation[];
    end: PastEnd;
    busy: boolean;
    /** The last read failed: said in words with Try again, never drawn as the end. */
    failed: boolean;
    /**
     * Read the next page. `held` is every operation Past already shows (the board's own closed ones and the pages read),
     * so the first read, from the newest, asks for them and a page more. Never from a cursor at the board's oldest row: the
     * board's closed rows are not always Past's newest prefix (tests/opsPastFirstPress.test.ts). Resolves with how many
     * operations it added.
     */
    older: (held: ReadonlySet<string>, size: number) => Promise<number>;
}

interface PastPage { rows: HydratedOperation[]; next: string | null; unsure: boolean }

function pageOf(body: unknown): PastPage | null {
    if (!body || typeof body !== 'object') return null;
    const b = body as Partial<PastPage>;
    if (!Array.isArray(b.rows) || !(b.next === null || typeof b.next === 'string') || typeof b.unsure !== 'boolean') return null;
    if (!b.rows.every((r) => !!r && typeof r === 'object' && typeof (r as { id?: unknown }).id === 'string')) return null;
    return b as PastPage;
}

/**
 * The centre's Past, read only when the viewer asks for an older page (`operations_past`): nothing is read on mount, on
 * choosing Past, or in the background, and nothing is kept once the centre closes (lib/readMemory.ts: out, an operation's
 * read). Every cursor the server gave is kept, newest place last. One it no longer finds (the operation it names reopened,
 * or is no longer the viewer's to read: its 400) is dropped and the same press reads on from the place before it, from the
 * newest only when none is left; within the press's reads, never a failure on screen for it.
 */
export function usePastOperations(): PastOperations {
    const [rows, setRows] = useState<HydratedOperation[]>([]);
    const [end, setEnd] = useState<PastEnd>('unknown');
    const [busy, setBusy] = useState(false);
    const [failed, setFailed] = useState(false);
    const rowsRef = useRef<HydratedOperation[]>([]);
    /** The cursors the server gave, in the order given: the last is where Older reads on from. */
    const cursorsRef = useRef<string[]>([]);
    const busyRef = useRef(false);

    const older = useCallback(async (held: ReadonlySet<string>, size: number): Promise<number> => {
        if (busyRef.current) return 0;
        busyRef.current = true;
        setBusy(true);
        setFailed(false);
        let added = 0;
        try {
            const have = new Set<string>([...held, ...rowsRef.current.map((r) => r.id)]);
            for (let i = 0; i < READS_A_PRESS; i++) {
                const after = cursorsRef.current[cursorsRef.current.length - 1] ?? null;
                const limit = after === null ? Math.min(PAST_READ_MOST, have.size + size) : Math.min(PAST_READ_MOST, size);
                let body: unknown;
                try {
                    body = await apiService.getStateSubset(`operations_past&limit=${limit}${after === null ? '' : `&after=${encodeURIComponent(after)}`}`);
                } catch (e) {
                    // A place the server no longer finds: read on from the one before it (the newest when none is left).
                    if (after !== null && (e as { status?: unknown } | null)?.status === 400) {
                        cursorsRef.current = cursorsRef.current.slice(0, -1);
                        continue;
                    }
                    throw e;
                }
                const page = pageOf(body);
                if (!page) throw new Error('operations_past: an answer of the wrong shape');
                const merged = new Map(rowsRef.current.map((r) => [r.id, r]));
                for (const r of page.rows) merged.set(r.id, r);
                rowsRef.current = [...merged.values()];
                setRows(rowsRef.current);
                if (page.next !== null) cursorsRef.current = [...cursorsRef.current, page.next];
                setEnd(page.next !== null ? 'more' : page.unsure ? 'unsure' : 'end');
                const fresh = page.rows.filter((r) => !have.has(r.id));
                for (const r of fresh) have.add(r.id);
                added += fresh.length;
                if (fresh.length > 0 || page.next === null) break;
            }
        } catch {
            setFailed(true);
        } finally {
            busyRef.current = false;
            setBusy(false);
        }
        return added;
    }, []);

    return { rows, end, busy, failed, older };
}
