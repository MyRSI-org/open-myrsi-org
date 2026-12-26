import { useEffect, useLayoutEffect, useRef } from 'react';
import { useNavigation } from '../../../../contexts/NavigationContext';
import apiService from '../../../../services/apiService';
import { isSubjectId } from '../../../shared/ui/surface/intelMeasure';
import { INTEL_SEARCH_MAX, type IntelIndexRow } from '../../../../lib/intelReads';
import { landIndexPage } from '../intelScreensModel';

/**
 * The v15 ways into a file BY HANDLE still in the app until their lanes move them onto the subject chip (a search result,
 * a request, a report card's viewDossier by handle; Diplomacy's `app:intel-open-subject`). The handle is looked up on the
 * Index as this reader (the server's gate: only a subject they can see something about is listed) and the file opens BY
 * ITS ID, so a handle never reaches the address. A handle with no file on the Index is searched for there instead; a
 * lookup that failed says so and claims nothing.
 */
export const OPEN_SUBJECT_EVENT = 'app:intel-open-subject';

/** The Index pages a lookup walks (newest first, a page of 100): past them the handle is searched for on the Index instead. */
const LOOKUP_PAGES = 10;

/** A handle as typed or pasted, ready to search and compare: trimmed, and one leading "@" (Discord's and RSI's) dropped. */
export function handleWords(raw: string): string {
    const t = raw.trim();
    return t.startsWith('@') ? t.slice(1) : t;
}

const handleKey = (raw: string): string => handleWords(raw).toLowerCase();

/**
 * Among `rows`, the handle that is exactly the typed one (trimmed, case aside): as typed first, else with one leading "@"
 * dropped on both sides. The server keeps a pasted "@", so a subject may be on file as "@Name" or as "Name", and either
 * way in finds it. `asTyped` says which matched.
 */
export function exactHandleMatch<T extends { handle: string }>(rows: readonly T[], typed: string): { row: T; asTyped: boolean } | null {
    const same = typed.trim().toLowerCase();
    const row = rows.find((r) => r.handle.trim().toLowerCase() === same);
    if (row) return { row, asTyped: true };
    const key = handleKey(typed);
    const near = rows.find((r) => handleKey(r.handle) === key);
    return near ? { row: near, asTyped: false } : null;
}

/**
 * The Index's row for exactly this handle (exactHandleMatch), as this reader sees it; null when none is listed. The search
 * matches every handle CONTAINING the words, newest first, so the walk goes on past the first page until the handle as typed
 * is found or the Index has no more; the other form ("@" aside) is answered when the handle as typed is not listed. A failed
 * read throws, unless the other form was already found (that row is answered). An aborted `signal` stops the walk after the
 * page in flight: it throws an AbortError and reads no further page.
 */
export async function findSubjectRowByHandle(handle: string, signal?: AbortSignal): Promise<IntelIndexRow | null> {
    const q = Array.from(handleWords(handle)).slice(0, INTEL_SEARCH_MAX).join('');
    let near: IntelIndexRow | null = null;
    let after: string | null = null;
    for (let i = 0; i < LOOKUP_PAGES; i++) {
        if (signal?.aborted) throw new DOMException('The handle lookup was stopped.', 'AbortError');
        let page: ReturnType<typeof landIndexPage>;
        try {
            page = landIndexPage(await apiService.getStateSubset(`intel_index&limit=100&q=${encodeURIComponent(q)}${after ? `&after=${encodeURIComponent(after)}` : ''}`));
        } catch (e) {
            if (near) return near;
            throw e;
        }
        if (!page) {
            if (near) return near;
            throw new Error('bad index page');
        }
        const hit = exactHandleMatch(page.rows, handle);
        if (hit?.asTyped) return hit.row;
        near = near ?? hit?.row ?? null;
        if (!page.next) return near;
        after = page.next;
    }
    return near;
}

export async function findSubjectByHandle(handle: string): Promise<string | null> {
    const wanted = handle.trim();
    const asId: unknown = wanted;
    if (isSubjectId(asId)) return asId.toLowerCase();
    return (await findSubjectRowByHandle(wanted))?.id ?? null;
}

export function useHandleOpen({ enabled, onFound, onMissing, onFailed }: {
    enabled: boolean;
    onFound: (id: string) => void;
    onMissing: (handle: string) => void;
    onFailed: () => void;
}): void {
    const { selectedDossierTarget, setSelectedDossierTarget } = useNavigation();
    const cb = useRef({ onFound, onMissing, onFailed });
    useLayoutEffect(() => { cb.current = { onFound, onMissing, onFailed }; });

    // Answers land only while the shell is mounted (a lookup outliving it opens nothing).
    const mounted = useRef(true);
    useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
    const openRef = useRef((handle: string) => {
        findSubjectByHandle(handle)
            // A handle with no file is searched for on the Index with its words: a pasted "@" aside, as the search drops it.
            .then((id) => { if (mounted.current) (id ? cb.current.onFound(id) : cb.current.onMissing(handleWords(handle))); })
            .catch(() => { if (mounted.current) cb.current.onFailed(); });
    });

    useEffect(() => {
        if (!enabled || !selectedDossierTarget) return;
        const target = selectedDossierTarget;
        setSelectedDossierTarget(null);
        openRef.current(target);
    }, [enabled, selectedDossierTarget, setSelectedDossierTarget]);

    useEffect(() => {
        if (!enabled) return undefined;
        const onEvent = (e: Event) => {
            const id = (e as CustomEvent<{ subjectId?: unknown }>).detail?.subjectId;
            if (typeof id === 'string' && id.trim() !== '') openRef.current(id);
        };
        window.addEventListener(OPEN_SUBJECT_EVENT, onEvent);
        return () => window.removeEventListener(OPEN_SUBJECT_EVENT, onEvent);
    }, [enabled]);
}
