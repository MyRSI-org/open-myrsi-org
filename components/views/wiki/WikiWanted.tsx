import React, { useCallback, useEffect, useRef } from 'react';
import type { WikiWantedEntry } from '../../../types';
import { useWiki } from '../../../contexts/WikiContext';
import Pager from '../../shared/ui/surface/Pager';
import ActionButton from '../../shared/ui/surface/ActionButton';
import { useCursorPages, type CursorPage } from '../../shared/ui/surface/useCursorPages';
import { formatAddress } from '../../../lib/addressable';

/**
 * Wanted: red words from pages the reader may read, most wanted first, each with how many of those pages hold them and
 * up to three of them named (`wiki_wanted`, the server's cursor, 20 a page), and Write it for a member who may add
 * pages. A failed read says so; nothing the reader may not read is counted. Each row leads with its count, then the
 * plain title and "Wanted by … and N more"; the most wanted row's Write it is the primary action.
 */
const FOCUS = 'outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-line';
/** A named page is a real link (its address: a new tab, a copied link) that opens in place on a plain click. */
const pageHref = (id: string) => formatAddress('/', { view: 'wiki', entity: { kind: 'page', id } });

export default function WikiWanted({ onOpenPage, onWrite }: { onOpenPage: (id: string) => void; onWrite?: (label: string) => void }) {
    const { readWanted, version } = useWiki();
    const load = useCallback(async (cursor: string | null): Promise<CursorPage<WikiWantedEntry, string>> => {
        const v = await readWanted(cursor);
        return { rows: v.entries, next: v.next };
    }, [readWanted]);
    const paged = useCursorPages(load);
    const seenRef = useRef(version);
    useEffect(() => {
        if (seenRef.current === version) return;
        seenRef.current = version;
        paged.refresh();
    }, [version, paged]);
    const headRef = useRef<HTMLHeadingElement>(null);
    const follow = (e: React.MouseEvent, id: string) => {
        if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
        e.preventDefault();
        onOpenPage(id);
    };

    return (
        <section aria-labelledby="wiki-wanted-head" className="flex flex-col gap-3" data-wiki-wanted="">
            <h2 id="wiki-wanted-head" ref={headRef} tabIndex={-1} className="m-0 font-mono text-[10px] font-medium uppercase tracking-[0.16em] text-accent">
                Most linked pages that do not exist
            </h2>
            {paged.status === 'error' && paged.rows.length === 0 ? (
                <div className="flex items-center gap-3 text-[13px] text-mute">
                    <span>Wanted is unavailable.</span>
                    <ActionButton variant="ghost" size="sm" onClick={paged.retry}>Try again</ActionButton>
                </div>
            ) : paged.status === 'loading' && paged.rows.length === 0 ? (
                <div className="space-y-2 animate-pulse" aria-busy="true">
                    <div className="h-10 rounded-md bg-panel" />
                    <div className="h-10 rounded-md bg-panel" />
                </div>
            ) : paged.rows.length === 0 ? (
                <p className="m-0 text-[13px] text-mute">Nothing is wanted.</p>
            ) : (
                <ul className="m-0 flex list-none flex-col divide-y divide-line-2 rounded-[10px] border border-line bg-panel p-0">
                    {paged.rows.map((w, i) => {
                        // The most wanted rows of the list (its first page) carry the heat 1e draws; the rest are quiet.
                        const rank = paged.page === 1 ? i : Number.POSITIVE_INFINITY;
                        const tone = rank === 0 ? 'text-risk' : rank === 1 ? 'text-warn' : 'text-mute';
                        const more = w.pageCount - w.sources.length;
                        return (
                            <li key={w.label} className={`flex items-center gap-4 px-4 py-3 ${rank === 0 ? 'bg-risk/5' : ''}`} data-wiki-wanted-row="">
                                <span className="flex w-10 flex-none flex-col items-center leading-none">
                                    <span className={`text-[18px] font-bold ${tone}`}>{w.pageCount}</span>
                                    <span className="mt-1 font-mono text-[8.5px] uppercase tracking-[0.12em] text-dim">{w.pageCount === 1 ? 'page' : 'pages'}</span>
                                </span>
                                <span className="min-w-0 flex-1">
                                    <span className="block text-[13.5px] font-semibold text-ink">{w.label}</span>
                                    {w.sources.length > 0 && (
                                        <span className="mt-0.5 block text-[12px] text-mute">
                                            {'Wanted by '}
                                            {w.sources.map((s, n) => (
                                                <React.Fragment key={s.id}>
                                                    {n > 0 && ', '}
                                                    <a href={pageHref(s.id)} className={`${FOCUS} text-mute underline decoration-line underline-offset-2 hover:text-ink`} onClick={(e) => follow(e, s.id)}>{s.title}</a>
                                                </React.Fragment>
                                            ))}
                                            {more > 0 && ` and ${more} more`}
                                        </span>
                                    )}
                                </span>
                                {onWrite && (
                                    <ActionButton variant={rank === 0 ? 'primary' : 'ghost'} size="sm" className="flex-none max-md:min-h-11" onClick={() => onWrite(w.label)}>
                                        Write it
                                    </ActionButton>
                                )}
                            </li>
                        );
                    })}
                </ul>
            )}
            {paged.status === 'error' && paged.rows.length > 0 && <p role="alert" className="m-0 text-[12px] text-risk">{"Couldn't read the next page of Wanted."}</p>}
            {(paged.hasOlder || paged.hasNewer) && (
                <Pager page={paged.page} pages={null} hasNext={paged.hasOlder} noun="wanted pages" nounOne="wanted page" onPage={(p) => (p > paged.page ? paged.older() : paged.newer())} busy={paged.status === 'loading'} focusRef={headRef} label="Wanted pages" />
            )}
        </section>
    );
}
