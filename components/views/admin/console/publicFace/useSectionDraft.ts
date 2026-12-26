import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { keepDraft, keptDraft } from './draftStore';

/**
 * One section's draft over the server's blob (the `mergeServerConfig` idiom the identity step uses): the fields the
 * admin changed survive a `settings_update` landing under them — another admin's save, or this page's own other
 * section — and every other field takes the server's value. `changed` is what differs from the server among the
 * touched fields, so a field typed and typed back is not an unsaved change — and it follows the server when that
 * moves, so the next save of the section never quietly writes the old value back over another admin's.
 *
 * `settle()` after a save: nothing is pending any more, and the draft becomes the server's again (what the server
 * kept, which may be less than what was sent — a link it would not keep is ''), now or when its refresh lands.
 *
 * `keep`: the page's key in the draft store. An unsaved draft outlives the page's unmount (a move to another
 * Public face tab) and comes back, on the server's values, when the page opens again; save and discard clear it.
 */
export interface SectionDraft<T> {
    draft: T;
    set: <K extends keyof T>(key: K, value: T[K]) => void;
    changed: ReadonlySet<keyof T>;
    discard: () => void;
    settle: () => void;
}

export function useSectionDraft<T extends object>(server: T, keep?: string): SectionDraft<T> {
    const [draft, setDraft] = useState<T>(() => {
        const left = keep !== undefined ? keptDraft(keep) : undefined;
        if (!left) return server;
        const next = { ...server } as Record<string, unknown>;
        for (const k of left.touched) if (Object.prototype.hasOwnProperty.call(server, k)) next[k] = left.draft[k];
        return next as T;
    });
    const [touched, setTouched] = useState<ReadonlySet<keyof T>>(() => {
        const left = keep !== undefined ? keptDraft(keep) : undefined;
        return new Set<keyof T>(left ? ([...left.touched].filter((k) => Object.prototype.hasOwnProperty.call(server, k)) as Array<keyof T>) : []);
    });
    const [prev, setPrev] = useState<T>(server);
    if (server !== prev) {
        setPrev(server);
        setDraft((d) => {
            const next = { ...server };
            // Only a real edit outlives the server's move: a touched field still holding the value the server had is
            // no change of the admin's, and keeping it would revert whatever moved under it.
            for (const k of touched) if (!Object.is(d[k], prev[k])) next[k] = d[k];
            return next;
        });
    }
    const serverRef = useRef(server);
    useEffect(() => { serverRef.current = server; });

    const set = useCallback(<K extends keyof T>(key: K, value: T[K]) => {
        setDraft((d) => ({ ...d, [key]: value }));
        setTouched((s) => (s.has(key) ? s : new Set<keyof T>(s).add(key)));
    }, []);

    const changed = useMemo(() => new Set<keyof T>([...touched].filter((k) => !Object.is(draft[k], server[k]))), [touched, draft, server]);

    // The draft waits in the store while it differs from the server; once it does not, it is cleared. Only the fields
    // that differ are kept as touched: one typed back to the server's value is no edit, and restoring it after another
    // admin saved that field would put the old value back as a "change" (the in-mount rule above, kept across tabs).
    useEffect(() => {
        if (keep === undefined) return;
        keepDraft(keep, changed.size > 0 ? { draft: draft as Record<string, unknown>, touched: new Set([...changed].map(String)) } : null);
    }, [keep, changed, draft]);

    const discard = useCallback(() => {
        setDraft(serverRef.current);
        setTouched(new Set<keyof T>());
    }, []);

    const settle = discard;

    return { draft, set, changed, discard, settle };
}
