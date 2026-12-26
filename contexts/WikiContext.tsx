// The Wiki's own context. Mounted by WikiView, so nothing here is read while the Wiki is off screen. It owns.
//   - the tree, as a pass-through of DataContext's `wikiPages` / `wikiPagesMeta` / `refreshWiki` (the Search Centre reads
//     the same list, and the realtime handler in DataCoreContext refreshes it on every `wiki_update` part), with the
//     read's own outcome, so a failed read says Unavailable rather than drawing an empty tree;
//   - the reads behind the module's screens, each made only by the screen that shows it (`useWikiHome`, `useWikiWanted`,
//     Linked from's later pages), read again on `app:realtime:wiki-update` while that screen is open;
//   - the reader's writes: the two taps (`wiki:mark` / `wiki:unmark`, answering the page's counts and the viewer's own
//     marks, the refresh of that CRUD) and Mark as checked.
// A page's own read stays with the page (hooks/useWikiPageDetail), keyed by the tree row's updatedAt.
import React, { createContext, use, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import apiService from '../services/apiService';
import { useData } from './DataContext';
import { useWatchSubset } from './useWatchSubset';
import { WIKI_UPDATE_EVENT } from '../lib/wikiRealtime';
import type { ListMeta, WikiBacklinksView, WikiHomeView, WikiMarksView, WikiPage, WikiPathStep, WikiPathView, WikiStaleReason, WikiWantedView } from '../types';
import { isWikiTemplate, type WikiMarkKind } from '../lib/wiki/vocab';
import { holdClassified } from '../lib/capture/heldClassified';
import { wantedHeldWords } from '../components/help/report/classifiedTitles';

export type WikiReadStatus = 'loading' | 'ready' | 'unavailable';
export interface WikiRead<T> { status: WikiReadStatus; data: T | null }

export interface WikiContextValue {
    pages: WikiPage[];
    pagesMeta: ListMeta | null;
    treeStatus: WikiReadStatus;
    refreshTree: () => Promise<void>;
    /** Counts the relays of `app:realtime:wiki-update` this view has heard: a screen re-reads what it shows when it moves. */
    version: number;
    readHome: (signal?: AbortSignal) => Promise<WikiHomeView>;
    readWanted: (after: string | null, signal?: AbortSignal) => Promise<WikiWantedView>;
    readBacklinks: (pageId: string, after: string) => Promise<WikiBacklinksView | null>;
    mark: (pageId: string, kind: WikiMarkKind, extra?: { reason?: WikiStaleReason; note?: string }) => Promise<WikiMarksView>;
    unmark: (pageId: string, kind: WikiMarkKind) => Promise<WikiMarksView>;
    markChecked: (pageId: string) => Promise<unknown>;
    /** The member's own tick on a step of a path (or on the path itself, Mark the path complete); answers the path. */
    setPathStep: (pathPageId: string, stepPageId: string, done: boolean) => Promise<WikiPathView>;
}

const WikiContext = createContext<WikiContextValue | null>(null);

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const isCount = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0;

/** A mark's answer, or a throw: a tap never draws a count the server did not send. */
export function landMarks(v: unknown): WikiMarksView {
    const mine = isObj(v) && isObj(v.myMarks) ? v.myMarks : null;
    if (!isObj(v) || !isCount(v.helpedCount) || !isCount(v.staleCount) || !mine || typeof mine.helped !== 'boolean' || typeof mine.stale !== 'boolean') {
        throw new Error('the answer was not one the wiki gives');
    }
    return { helpedCount: v.helpedCount, staleCount: v.staleCount, myMarks: { helped: mine.helped, stale: mine.stale } };
}

function landKey<T>(body: unknown, key: string, check: (v: Record<string, unknown>) => boolean): T {
    const v = isObj(body) ? body[key] : null;
    if (!isObj(v) || !check(v)) throw new Error(`the ${key} read answered nothing it could use`);
    return v as T;
}
const isBacklinks = (v: Record<string, unknown>) => Array.isArray(v.items) && isCount(v.withheld);

/** A tick's answer (the path as the member now reads it, their own ticks), or a throw: never a guessed tick. */
export function landPath(v: unknown): WikiPathView {
    const steps = isObj(v) && Array.isArray(v.steps) ? v.steps : null;
    if (!isObj(v) || !steps || typeof v.complete !== 'boolean') throw new Error('the answer was not one the wiki gives');
    const out: WikiPathStep[] = steps.map((s) => {
        if (!isObj(s) || typeof s.id !== 'string' || typeof s.title !== 'string' || typeof s.done !== 'boolean' || !isCount(s.minutes) || !isWikiTemplate(s.template)) {
            throw new Error('the answer was not one the wiki gives');
        }
        return { id: s.id, title: s.title, template: s.template, minutes: s.minutes, done: s.done };
    });
    return { steps: out, complete: v.complete };
}

export const WikiProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
    const { wikiPages, wikiPagesMeta, refreshWiki, rpcAction } = useData();
    // The tree is re-read on a signal only while the Wiki is open.
    useWatchSubset('wiki');
    const [treeStatus, setTreeStatus] = useState<WikiReadStatus>('loading');
    const [version, setVersion] = useState(0);
    // Wanted's labels are judged against the tree as it is when the read lands.
    const pagesRef = useRef(wikiPages);
    useLayoutEffect(() => { pagesRef.current = wikiPages; });

    const refreshTree = useCallback(async () => {
        let failed = false;
        await refreshWiki({ onFailed: () => { failed = true; } });
        setTreeStatus(failed ? 'unavailable' : 'ready');
    }, [refreshWiki]);

    // The tree is read when the Wiki opens (the realtime handler keeps it current after).
    useEffect(() => {
        let live = true;
        let failed = false;
        refreshWiki({ onFailed: () => { failed = true; } }).then(() => { if (live) setTreeStatus(failed ? 'unavailable' : 'ready'); });
        return () => { live = false; };
    }, [refreshWiki]);

    useEffect(() => {
        const onRelay = () => setVersion((n) => n + 1);
        window.addEventListener(WIKI_UPDATE_EVENT, onRelay);
        return () => window.removeEventListener(WIKI_UPDATE_EVENT, onRelay);
    }, []);

    const readHome = useCallback(async (signal?: AbortSignal) =>
        landKey<WikiHomeView>(await apiService.getWikiHome(signal), 'wikiHome', (v) => 'startHere' in v && 'featured' in v), []);
    const readWanted = useCallback(async (after: string | null, signal?: AbortSignal) => {
        const view = landKey<WikiWantedView>(await apiService.getWikiWanted(after, signal), 'wikiWanted', (v) => Array.isArray(v.entries));
        // A red link a classified page gives joins the report picture's classified net, its label and its source.
        holdClassified(`wiki:wanted:${after ?? ''}`, wantedHeldWords(view, pagesRef.current ?? []));
        return view;
    }, []);
    const readBacklinks = useCallback(async (pageId: string, after: string) => {
        const body = await apiService.getWikiBacklinks(pageId, after);
        return body === null ? null : landKey<WikiBacklinksView>(body, 'wikiBacklinks', isBacklinks);
    }, []);

    const mark = useCallback(async (pageId: string, kind: WikiMarkKind, extra?: { reason?: WikiStaleReason; note?: string }) =>
        landMarks(await rpcAction('wiki:mark', { pageId, kind, ...(extra?.reason ? { reason: extra.reason } : {}), ...(extra?.note ? { note: extra.note } : {}) })), [rpcAction]);
    const unmark = useCallback(async (pageId: string, kind: WikiMarkKind) => landMarks(await rpcAction('wiki:unmark', { pageId, kind })), [rpcAction]);
    // Mark as checked moves the page's flagged dot: the tree is read again (the page re-reads itself after).
    const markChecked = useCallback(async (pageId: string) => {
        const answer = await rpcAction('wiki:mark_checked', { pageId });
        void refreshTree();
        return answer;
    }, [rpcAction, refreshTree]);

    // A tick is the member's own and sends nothing: the page draws the server's answer, no refresh is owed.
    const setPathStep = useCallback(async (pathPageId: string, stepPageId: string, done: boolean) =>
        landPath(await rpcAction('wiki:set_path_step', { pathPageId, stepPageId, done })), [rpcAction]);

    const value = useMemo<WikiContextValue>(() => ({
        pages: wikiPages, pagesMeta: wikiPagesMeta, treeStatus, refreshTree, version,
        readHome, readWanted, readBacklinks, mark, unmark, markChecked, setPathStep,
    }), [wikiPages, wikiPagesMeta, treeStatus, refreshTree, version, readHome, readWanted, readBacklinks, mark, unmark, markChecked, setPathStep]);

    return <WikiContext value={value}>{children}</WikiContext>;
};

export const useWiki = (): WikiContextValue => {
    const ctx = use(WikiContext);
    if (!ctx) throw new Error('useWiki must be used within a WikiProvider');
    return ctx;
};

/** A screen's one read, made while it is mounted and again on each relay; a failure is Unavailable, never an empty answer. */
function useScreenRead<T>(read: (signal: AbortSignal) => Promise<T>, version: number): WikiRead<T> & { retry: () => void } {
    const [state, setState] = useState<WikiRead<T>>({ status: 'loading', data: null });
    const [nonce, setNonce] = useState(0);
    useEffect(() => {
        const ctrl = new AbortController();
        read(ctrl.signal).then(
            (data) => { if (!ctrl.signal.aborted) setState({ status: 'ready', data }); },
            () => { if (!ctrl.signal.aborted) setState((s) => ({ status: 'unavailable', data: s.data })); },
        );
        return () => ctrl.abort();
    }, [read, version, nonce]);
    const retry = useCallback(() => setNonce((n) => n + 1), []);
    return { ...state, retry };
}

/** The Wiki home's five blocks (`wiki_home`), read while the home is open. */
export function useWikiHome() {
    const { readHome, version } = useWiki();
    return useScreenRead(readHome, version);
}

/** Wanted's first page (`wiki_wanted`), read while Wanted is open. */
export function useWikiWanted() {
    const { readWanted, version } = useWiki();
    const read = useCallback((signal: AbortSignal) => readWanted(null, signal), [readWanted]);
    return useScreenRead(read, version);
}
