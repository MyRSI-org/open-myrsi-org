import { useCallback, useEffect, useState } from 'react';
import apiService from '../services/apiService';
import { createHandover } from '../lib/handover';
import type { WikiPageDetail } from '../types';

/**
 * The v15 bridge's one page read. The page as THIS reader may read it, every link projected on the server (a target they
 * may not read arrives as `{ kind, nid }`), media signed. It is read when a page opens and kept in this hook, never in a
 * context.
 *
 * The server answers ONE 404 for a page that is missing, another org's or unreadable; that is `notFound` here, one word
 * for all three. `version` is the tree row's `updatedAt`: when a save (this tab's or another's, through the realtime tree
 * refresh) moves it, the page is read again; a background read keeps what is on screen until its answer lands.
 */
export type WikiPageDetailStatus = 'loading' | 'ready' | 'notFound' | 'error';

export interface WikiPageDetailState {
    status: WikiPageDetailStatus;
    page: WikiPageDetail | null;
    /** Read the page again (after a save in this tab, or a failed load). */
    reload: () => void;
}

/** The one read: null for the one 404, or for a body that is not the page asked for. */
export async function fetchWikiPageDetail(pageId: string, signal?: AbortSignal): Promise<WikiPageDetail | null> {
    const body: unknown = await apiService.getWikiPage(pageId, signal);
    const page = body && typeof body === 'object' ? (body as { wikiPage?: unknown }).wikiPage : null;
    if (!page || typeof page !== 'object' || (page as { id?: unknown }).id !== pageId) return null;
    return page as WikiPageDetail;
}

/**
 * A deep link to a page (`?view=wiki&page=<uuid>`) waited for the tree before the page mounted and read its body (two round
 * trips). The Wiki starts the page's read as it opens instead, beside the tree's, and the page's own read takes it (once;
 * `lib/handover.ts`: one at a time, 10 s at most). A page keyed by its tree row (`version`, the row's `updatedAt`) takes only
 * the page the row describes (the same `updatedAt`); anything else, a 404 or a failure included, is read again, so the answer
 * drawn is never older than the tree. A page outside the tree (no version) takes it as it is: it is the read that page makes,
 * only sent sooner. Left untaken, it is aborted.
 */
const early = createHandover<{ read: Promise<WikiPageDetail | null>; claim: () => void }>();

/** Starts `pageId`'s read for the page that will show it; the returned function drops (and aborts) it if nothing took it. */
export function primeWikiPageDetail(pageId: string): () => void {
    const ctrl = new AbortController();
    const read = fetchWikiPageDetail(pageId, ctrl.signal);
    read.catch(() => undefined);
    let claimed = false;
    // Dropped, replaced or out of time with nobody waiting on it: nothing will draw it.
    early.give(pageId, { read, claim: () => { claimed = true; } }, () => { if (!claimed) ctrl.abort(); });
    return () => early.drop(pageId);
}

/** The early read when it answers for this key: the row's own page, or (outside the tree) whatever it answered. */
function takeEarly(pageId: string, version: string | undefined, signal: AbortSignal): Promise<WikiPageDetail | null> | null {
    const held = early.peek(pageId);
    if (held === null) return null;
    held.claim();
    early.take(pageId);
    if (version === undefined) return held.read;
    return held.read.then(
        (page) => (page !== null && page.updatedAt === version ? page : fetchWikiPageDetail(pageId, signal)),
        () => fetchWikiPageDetail(pageId, signal),
    );
}

interface Settled { key: string; status: Exclude<WikiPageDetailStatus, 'loading'>; page: WikiPageDetail | null }

export function useWikiPageDetail(pageId: string | null, version?: string): WikiPageDetailState {
    const [nonce, setNonce] = useState(0);
    const [settled, setSettled] = useState<Settled | null>(null);
    const key = pageId ? `${pageId}#${version ?? ''}#${nonce}` : '';

    useEffect(() => {
        if (!pageId) return undefined;
        const ctrl = new AbortController();
        // The page's first read takes the early one (a later read, a reload included, finds it taken).
        (takeEarly(pageId, version, ctrl.signal) ?? fetchWikiPageDetail(pageId, ctrl.signal)).then(
            (page) => { if (!ctrl.signal.aborted) setSettled({ key, status: page ? 'ready' : 'notFound', page }); },
            () => { if (!ctrl.signal.aborted) setSettled({ key, status: 'error', page: null }); },
        );
        return () => ctrl.abort();
    }, [pageId, key, version]);

    const reload = useCallback(() => setNonce((n) => n + 1), []);

    if (!pageId) return { status: 'notFound', page: null, reload };
    // The answer for this key, or (while a newer read runs) the last answer for the SAME page, kept on screen.
    if (settled && settled.key === key) return { status: settled.status, page: settled.page, reload };
    if (settled && settled.page?.id === pageId && settled.status === 'ready') return { status: 'ready', page: settled.page, reload };
    return { status: 'loading', page: null, reload };
}
