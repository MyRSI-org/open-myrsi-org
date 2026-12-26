import React, { useEffect, useId, useMemo, useState } from 'react';
import type { WikiPage } from '../../../../types';
import { SkeletonRows } from '../../../shared/ui/surface/Skeleton';
import { SKELETON_DELAY_MS } from '../../../shared/ui/surface/useShownAfter';
import { useMenuKeys } from './menuKeys';
import {
    PICKER_Q_MAX, PICKER_TARGETS_MIN, createRow, landTargets, moreMayMatch, pageRows, pickerWords, targetRows,
    type PickerRow, type WikiLinkTargetsAnswer,
} from './wikiLinkPickerModel';

/**
 * The link picker. Two doors, one picker: typing `[[` in the words (the editor passes its keys here) and Link to (its own
 * search field, the selection's words to start). Pages first, from the reader's own tree with Jump to's ranking (to rung 2),
 * so a page they may not read is never offered; then the other kinds, read from the server once the typing pauses (each kind's
 * own rule), "Not a page" on each; last, Create "…" as a new page, which inserts a red link. A failed read of the other kinds
 * says so with Try again, never "no more". A lesson's Add required reading opens it on pages alone (`pagesOnly`: a reading
 * card names a page, so no other kind is read and nothing is created); with no tree held it says the page list is being read
 * or is unavailable, never "no page matches".
 */
interface Props {
    pages: readonly WikiPage[];
    readTargets: (q: string, signal: AbortSignal) => Promise<unknown>;
    /** The words typed after `[[`; absent for Link to, which brings its own field. */
    query?: string;
    /** Link to's opening words (the selection). */
    initialQuery?: string;
    onPick: (row: PickerRow) => void;
    onClose: () => void;
    keyRef?: React.MutableRefObject<((e: KeyboardEvent) => boolean) | null>;
    /** Pages alone (Add required reading): no other kind is asked for and no red link is offered. */
    pagesOnly?: boolean;
    /** Whether the reader's tree is held (the picker's pages); `ready` when the host does not say. */
    pagesStatus?: 'ready' | 'loading' | 'unavailable';
    /** Read the tree again (offered beside "The page list is unavailable."). */
    onRetryPages?: () => void;
}

type Targets =
    | { status: 'idle' }
    | { status: 'loading'; q: string }
    | { status: 'ready'; q: string; answer: WikiLinkTargetsAnswer }
    | { status: 'unavailable'; q: string };

const DEBOUNCE_MS = 250;

const WikiLinkPicker: React.FC<Props> = ({ pages, readTargets, query, initialQuery = '', onPick, onClose, keyRef, pagesOnly = false, pagesStatus = 'ready', onRetryPages }) => {
    const door = query === undefined;
    const [typed, setTyped] = useState(initialQuery);
    const words = pickerWords(door ? typed : query);
    const [targets, setTargets] = useState<Targets>({ status: 'idle' });
    const [attempt, setAttempt] = useState(0);
    const id = useId();

    const ask = Array.from(words).slice(0, PICKER_Q_MAX).join('');
    const asks = !pagesOnly && Array.from(ask).length >= PICKER_TARGETS_MIN;
    useEffect(() => {
        if (!asks) return undefined;
        const ctl = new AbortController();
        const timer = setTimeout(() => {
            setTargets({ status: 'loading', q: ask });
            readTargets(ask, ctl.signal)
                .then((body) => { if (!ctl.signal.aborted) setTargets({ status: 'ready', q: ask, answer: landTargets(body) }); })
                .catch(() => { if (!ctl.signal.aborted) setTargets({ status: 'unavailable', q: ask }); });
        }, DEBOUNCE_MS);
        return () => { clearTimeout(timer); ctl.abort(); };
    }, [ask, asks, readTargets, attempt]);

    const current = asks && targets.status !== 'idle' && targets.q === ask ? targets : null;
    const rows = useMemo(() => {
        const out = pageRows(pages, words);
        if (current?.status === 'ready') out.push(...targetRows(current.answer));
        const create = pagesOnly ? null : createRow(words);
        if (create) out.push(create);
        return out;
    }, [pages, words, current, pagesOnly]);

    const { active, setActive, onKey } = useMenuKeys(rows.length, (i) => onPick(rows[i]), onClose, words);
    useEffect(() => {
        if (!keyRef) return undefined;
        keyRef.current = (e) => onKey(e);
        return () => { keyRef.current = null; };
    }, [keyRef, onKey]);

    const firstOther = rows.findIndex((r) => r.type === 'target' && r.notPage);

    return (
        <div className="flex flex-col" data-testid="wiki-link-picker">
            <div className="flex flex-wrap items-center gap-2 border-b border-line bg-panel-2 px-3 py-2.5">
                <i className={`fa-solid ${pagesOnly ? 'fa-book-open' : 'fa-link'} text-[10px] text-accent`} aria-hidden="true" />
                <span className="min-w-0 flex-1 font-mono text-[10px] tracking-[0.12em] text-mute">{pagesOnly ? 'REQUIRED READING' : 'LINK TO'}</span>
                <span className="hidden font-mono text-[10px] text-faint md:inline" aria-hidden="true">↑↓ move · ⏎ insert · esc cancel</span>
            </div>
            {door && (
                <div className="border-b border-line px-3 py-2.5">
                    <input
                        autoFocus
                        value={typed}
                        maxLength={200}
                        onChange={(e) => setTyped(e.target.value)}
                        onKeyDown={(e) => { if (onKey(e)) e.preventDefault(); }}
                        role="combobox"
                        aria-expanded="true"
                        aria-controls={id}
                        aria-activedescendant={rows[active] ? `${id}-${active}` : undefined}
                        aria-label={pagesOnly ? 'Add required reading' : 'Link to'}
                        placeholder={pagesOnly ? 'A wiki page…' : 'A page, a member, an operation…'}
                        className="w-full bg-transparent text-[13px] text-ink outline-hidden placeholder:text-mute"
                    />
                </div>
            )}
            <div id={id} role="listbox" aria-label={pagesOnly ? 'Add required reading' : 'Link to'} className="max-h-[340px] overflow-y-auto">
                {rows.map((row, i) => {
                    const lit = i === active;
                    const create = row.type === 'create';
                    return (
                        <div
                            key={row.key}
                            id={`${id}-${i}`}
                            role="option"
                            aria-selected={lit}
                            data-row={row.key}
                            onMouseEnter={() => setActive(i)}
                            onClick={() => onPick(row)}
                            className={`flex cursor-pointer items-center gap-2.5 border-b border-l-2 border-b-line px-3 py-2.5 ${lit ? 'border-l-accent bg-accent/8' : 'border-l-transparent'} ${create ? 'bg-panel-2' : ''} ${i === firstOther ? 'border-t border-t-line-2' : ''}`}
                        >
                            <i className={`fa-solid ${row.icon} w-[13px] text-center text-[10px] ${lit ? 'text-accent' : create ? 'text-risk' : 'text-mute'}`} aria-hidden="true" />
                            <div className="min-w-0 flex-1">
                                <div className={`truncate text-[12.5px] leading-tight ${lit ? 'font-semibold text-ink' : 'font-medium text-ink-2'}`}>{row.title}</div>
                                <div className="mt-1 truncate font-mono text-[10px] text-dim">{row.meta}</div>
                            </div>
                            {row.type === 'target' && row.notPage && (
                                <span className="flex-none rounded-[3px] border border-info/40 px-1.5 py-1 font-mono text-[9px] font-bold text-info">NOT A PAGE</span>
                            )}
                        </div>
                    );
                })}
            </div>
            {pages.length === 0 && pagesStatus === 'loading' && (
                <SkeletonRows rows={3} bar="h-9" label="Reading the page list" delay={SKELETON_DELAY_MS} data-picker-pages="loading" className="px-3 py-2" />
            )}
            {pages.length === 0 && pagesStatus === 'unavailable' && (
                <div className="flex items-center gap-2 px-3 py-2 text-[11.5px] text-mute" role="status" data-picker-pages="unavailable">
                    <span className="min-w-0 flex-1">The page list is unavailable.</span>
                    {onRetryPages && <button type="button" className="font-semibold text-accent hover:text-accent-hover" onClick={onRetryPages}>Try again</button>}
                </div>
            )}
            {pagesOnly && pagesStatus === 'ready' && rows.length === 0 && (
                <p className="m-0 px-3 py-2 text-[11.5px] text-mute" role="status">No page you can read matches.</p>
            )}
            {current?.status === 'loading' && (
                <SkeletonRows rows={2} bar="h-9" label="Looking for members, operations and records" delay={SKELETON_DELAY_MS} className="px-3 py-2" />
            )}
            {(current?.status === 'unavailable' || (current?.status === 'ready' && moreMayMatch(current.answer))) && (
                <div className="flex items-center gap-2 px-3 py-2 text-[11.5px] text-mute" role="status">
                    {current.status === 'unavailable' && (
                        <>
                            <span className="min-w-0 flex-1">Members, operations and records are unavailable.</span>
                            <button type="button" className="font-semibold text-accent hover:text-accent-hover" onClick={() => setAttempt((n) => n + 1)}>Try again</button>
                        </>
                    )}
                    {current.status === 'ready' && <span>Type more of the name to narrow.</span>}
                </div>
            )}
        </div>
    );
};

export default WikiLinkPicker;
