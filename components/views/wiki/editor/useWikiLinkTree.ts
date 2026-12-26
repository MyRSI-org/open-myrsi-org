import { useCallback, useEffect, useRef, useState } from 'react';
import { useData } from '../../../../contexts/DataContext';
import { useIsFetching } from '../../../../contexts/useIsFetching';
import { useSubsetCurrent, useWatchSubset } from '../../../../contexts/useWatchSubset';
import type { WikiPage } from '../../../../types';

/** The picker's pages: the author's own Wiki tree, whether it is held yet, and a way to read it again. */
export interface WikiLinkTree { pages: readonly WikiPage[]; status: 'ready' | 'loading' | 'unavailable'; retry: () => void }

const NO_PAGES: readonly WikiPage[] = [];

/**
 * The author's own Wiki tree for the link picker, read once when a door first opens without it. A page the author may
 * not read is never in it, so the picker never offers one.
 *
 * A tree an earlier screen read and left has followed no signal since (a page reclassified, put behind a marker or
 * deleted), so it is not offered until a read under this door's watch lands (useSubsetCurrent): until then the door reads
 * it as it reads a tree it does not hold. The read's end re-renders the hook (useIsFetching), and that render asks again.
 */
export function useWikiLinkTree(open: boolean): WikiLinkTree {
    const { wikiPages, wikiPagesMeta, refreshWiki } = useData();
    useWatchSubset('wiki', open);
    const current = useSubsetCurrent('wiki');
    useIsFetching('wiki');
    const held = current && (!!wikiPagesMeta || (wikiPages ?? []).length > 0);
    const pages = held ? wikiPages ?? NO_PAGES : NO_PAGES;
    const [attempt, setAttempt] = useState(0);
    const [failedAt, setFailedAt] = useState<number | null>(null);
    const askedRef = useRef(-1);
    useEffect(() => {
        if (!open || held || askedRef.current === attempt || !refreshWiki) return;
        askedRef.current = attempt;
        void refreshWiki({ onFailed: () => setFailedAt(attempt) });
    }, [open, held, attempt, refreshWiki]);
    const status = held ? 'ready' : failedAt === attempt ? 'unavailable' : 'loading';
    const retry = useCallback(() => setAttempt((n) => n + 1), []);
    return { pages, status, retry };
}
