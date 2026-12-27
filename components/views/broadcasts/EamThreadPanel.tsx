import React, { useEffect, useId } from 'react';
import { ActionButton, MonoLabel } from '../../shared/ui';
import { useFormatDate } from '../../../contexts/AuthContext';
import { formatUserDateTime } from '../../../lib/time';
import type { EamThread } from '../../../types';
import { EamGoneError, fetchEamThread } from './eamReads';
import { THREAD_GONE, THREAD_LINE_WORD, threadCutLine } from './eamModel';
import { EamPersonName } from './EamDeliveryPanel';
import { useKeysetList } from './useKeysetList';

const SKELETON_LINE = 'block h-3 rounded bg-well animate-pulse';
const noNext = (): null => null;

export interface EamThreadPanelProps {
    /** The message (its first send's id). */
    eamId: string;
    /**
     * The log's line count for this message. The log re-reads on the realtime signal it already has; when its count
     * passes what is on screen (an update, the stand-down) the thread is read again. No signal of its own.
     */
    lines?: number | null;
    personLink?: 'record' | 'none';
    className?: string;
}

/**
 * One emergency message's whole thread, in the open message's panel the log row opens (OPERATE › Broadcasts): the
 * first send, every update and the stand-down, oldest first, each with who wrote it and when. Read from
 * `eam_thread`, which the server gates exactly as the log (`admin:broadcast:eam`, Client-refused, org-scoped). Past
 * its 90 days a message is gone, and the panel says so; a read cut at the line cap says how many it shows.
 */
export default function EamThreadPanel({ eamId, lines = null, personLink = 'record', className = '' }: EamThreadPanelProps) {
    const fmt = useFormatDate();
    const headingId = useId();
    const list = useKeysetList<EamThread>(eamId, () => fetchEamThread(eamId), noNext);
    const thread = list.pages[0] ?? null;

    const { reload } = list;
    const have = thread?.total ?? null;
    useEffect(() => {
        if (lines === null || have === null || lines <= have) return;
        reload();
    }, [lines, have, reload]);

    return (
        <section aria-labelledby={headingId} className={`flex flex-col gap-3 min-w-0 ${className}`} data-testid="eam-thread">
            <MonoLabel as="h3" id={headingId} size="xs" tone="accent">Thread</MonoLabel>

            {list.status === 'loading' && (
                <div aria-busy="true" aria-label="Loading thread" className="flex flex-col gap-3">
                    <span className={`${SKELETON_LINE} w-1/3`} aria-hidden="true" />
                    <span className={`${SKELETON_LINE} w-2/3`} aria-hidden="true" />
                </div>
            )}

            {list.status === 'error' && (list.failure instanceof EamGoneError ? (
                <p role="alert" className="text-[12.5px] text-ink-2" data-testid="eam-thread-gone">{THREAD_GONE}</p>
            ) : (
                <div role="alert" className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[12.5px] text-risk">
                    <span>Couldn&apos;t load thread</span>
                    <ActionButton variant="link" size="sm" onClick={list.retry}>Try again</ActionButton>
                </div>
            ))}

            {list.status === 'ready' && thread && (
                <>
                    {list.refreshFailed && (
                        <div role="status" className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[12.5px] text-warn">
                            <span>Couldn&apos;t refresh. This may be out of date.</span>
                            <ActionButton variant="link" size="sm" onClick={list.reload}>Try again</ActionButton>
                        </div>
                    )}
                    <ol className="flex flex-col divide-y divide-line-2 rounded-[12px] border border-line bg-panel">
                        {thread.lines.map((line) => (
                            <li key={line.id} className="flex flex-col gap-1.5 px-[18px] py-3 min-w-0" data-testid="eam-thread-line" data-kind={line.kind}>
                                <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[12.5px] text-mute min-w-0">
                                    <MonoLabel size="xs" tone="faint">{THREAD_LINE_WORD[line.kind]}</MonoLabel>
                                    <EamPersonName person={line.sender} link={personLink} />
                                    <time dateTime={line.at} className="font-mono text-[11.5px] tabular-nums text-dim">{formatUserDateTime(line.at, fmt.prefs)}</time>
                                </div>
                                <p className="max-w-[46rem] text-[13.5px] leading-snug text-ink whitespace-pre-line break-words">{line.body}</p>
                            </li>
                        ))}
                    </ol>
                    {thread.lines.length < thread.total && (
                        <p className="text-[12.5px] text-mute" data-testid="eam-thread-cut">{threadCutLine(thread.lines.length, thread.total)}</p>
                    )}
                </>
            )}
        </section>
    );
}
