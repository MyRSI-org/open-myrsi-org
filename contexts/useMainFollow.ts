import { useCallback, useEffect, useMemo, useRef } from 'react';

/** How long after a save the bundle's re-read waits, so a run of saves sends one. */
export const MAIN_FOLLOW_MS = 400;
/** A re-read owed this long goes even while a save is still out (one that never answers must not hold it for ever). */
export const MAIN_FOLLOW_MAX_MS = 4_000;

/**
 * An admin's save answers, then settles: the wrapper lands what the server accepted and resolves, and `main` follows
 * once, unawaited, for everything the sent fields cannot say (a count, a cleaned link, what the projection hides).
 */
export interface MainFollow {
    /** Owe one re-read: 400 ms after the last save of a run, never while one of them is out, and none once a `main` begun since has landed. */
    soon: () => void;
    /**
     * Read now and wait until it lands (a save whose landing could not be made). It pays what `soon` owed once it lands; one that
     * fails (rethrown) or lands nothing leaves the follow owed, so it still runs.
     */
    now: () => Promise<void>;
    /**
     * One save: the write answers, `land` draws what the server accepted (false: it cannot, so `main` is waited for) and the
     * save resolves with the answer. Nothing is painted before the answer; a refusal paints nothing, owes the re-read and
     * rethrows. An answer OLDER than what the tab already draws lands nothing and waits for `main`: a `main` begun after the
     * save was sent has landed (another admin's newer value may be in it), or a later save of the same `order` has answered.
     */
    save: (send: () => Promise<any>, land: (answer: any) => boolean | Promise<boolean>, opts?: SaveOptions) => Promise<any>;
}

export interface SaveOptions {
    /** Saves that write one thing (a blob, a row, the module switches) share a key: the last one SENT is the one drawn. */
    order?: string;
    /** False where the landing draws nothing it sent (it reads its own row after the answer, or draws nothing at all). */
    drawsSent?: boolean;
}

/** What DataContext hands over beside `refreshMainState`: the things only the `main` read's owner can do. */
export interface MainLandings {
    /** Drop a `main` read still out: it may have started before a write whose value has just landed. The save owes a fresh one. */
    supersede: () => void;
    /** A mark on the `main` reads begun so far, for `landedSince`. */
    begun: () => number;
    /** A `main` begun after that mark has landed: what the tab draws is newer than anything sent or read before it. */
    landedSince: (mark: number) => boolean;
    /** The same, and it brought the roster: one whose roster read failed leaves what it left out still owed. */
    wholeSince: (mark: number) => boolean;
    /** A `main` begun after that mark is still out, and nothing has dropped it. */
    outSince: (mark: number) => boolean;
    /** Read `main` once, the follow's: it goes on to no other read when dropped (whatever dropped it is, or owes, a newer one). */
    read: () => Promise<void>;
    /**
     * Land the module switches (`orgMeta.features`) from a save's own answer. False, and nothing lands, when they switch a module
     * on that this tab holds off: the bundle holds its settings back while it is off, so the two arrive together with `main`.
     */
    landFeatures: (features: Record<string, unknown>) => boolean;
}

export function useMainFollow(refreshMain: () => Promise<void>, landings: { readonly current: MainLandings | null }): MainFollow {
    const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
    const owedSince = useRef<number | null>(null);
    /** The mark at the ANSWER of the last save a re-read is owed for: a `main` begun after it holds every write it is owed for. */
    const owedFrom = useRef(0);
    const out = useRef(0);
    const sent = useRef(0);
    const answered = useRef(new Map<string, number>());

    const clear = useCallback(() => {
        if (timer.current !== null) clearTimeout(timer.current);
        timer.current = null;
    }, []);

    const arm = useCallback(() => {
        clear();
        const fire = () => {
            timer.current = null;
            const main = landings.current;
            const since = owedSince.current ?? Date.now();
            // A read begun since (somebody's own wait, a signal's) pays it once it lands; another would only drop the one waited for.
            const paid = main?.wholeSince(owedFrom.current) ?? false;
            const hold = out.current > 0 || (main?.outSince(owedFrom.current) ?? false);
            if (!paid && hold && Date.now() - since < MAIN_FOLLOW_MAX_MS) {
                timer.current = setTimeout(fire, MAIN_FOLLOW_MS);
                return;
            }
            owedSince.current = null;
            if (!paid) void (main ? main.read() : refreshMain());
        };
        timer.current = setTimeout(fire, MAIN_FOLLOW_MS);
    }, [clear, landings, refreshMain]);

    const owe = useCallback((from: number) => {
        owedSince.current ??= Date.now();
        owedFrom.current = Math.max(owedFrom.current, from);
        // A run of saves that never pauses keeps the timer it has once the re-read has been owed long enough.
        if (timer.current !== null && Date.now() - owedSince.current >= MAIN_FOLLOW_MAX_MS) return;
        arm();
    }, [arm]);
    const soon = useCallback(() => owe(landings.current?.begun() ?? 0), [landings, owe]);

    const now = useCallback(async () => {
        const owed = owedSince.current;
        clear();
        owedSince.current = null;
        const main = landings.current;
        const mark = main?.begun() ?? 0;
        let failed: { error: unknown } | null = null;
        try {
            await refreshMain();
        } catch (error) {
            failed = { error };
        }
        // A read that failed, or landed nothing, paid nothing: the follow stays owed (from when it first was) and still runs.
        if (failed !== null || (main !== null && !main.landedSince(mark))) {
            owedSince.current = owed;
            owe(mark);
        }
        if (failed !== null) throw failed.error;
    }, [clear, landings, owe, refreshMain]);

    const save = useCallback(async (
        send: () => Promise<any>,
        land: (answer: any) => boolean | Promise<boolean>,
        { order, drawsSent = true }: SaveOptions = {},
    ): Promise<any> => {
        const mark = landings.current?.begun() ?? 0;
        const seq = ++sent.current;
        let answer: any;
        // While it is out, an owed re-read waits for its answer.
        out.current += 1;
        try {
            answer = await send();
        } catch (e) {
            soon();
            throw e;
        } finally {
            out.current -= 1;
        }
        const late = order !== undefined && seq < (answered.current.get(order) ?? 0);
        if (drawsSent && (late || landings.current?.landedSince(mark))) {
            await now();
            return answer;
        }
        if (order !== undefined) answered.current.set(order, seq);
        // A `main` still out may have started before this write: it must not put the old value back over the landing.
        landings.current?.supersede();
        const answeredAt = landings.current?.begun() ?? 0;
        if (await land(answer)) owe(answeredAt);
        else await now();
        return answer;
    }, [landings, now, owe, soon]);

    useEffect(() => clear, [clear]);

    return useMemo(() => ({ soon, now, save }), [soon, now, save]);
}
