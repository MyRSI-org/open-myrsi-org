import React, { useCallback, useEffect, useRef, useState } from 'react';
import { REALTIME_RECONNECTED_EVENT } from '../../../contexts/DataCoreContext';
import type { IntelMyReport } from '../../../lib/intelReads';
import type { IntelReviewState } from '../../../lib/intelVocab';
import EmptyNote from '../../shared/ui/surface/EmptyNote';
import MonoLabel from '../../shared/ui/surface/MonoLabel';
import Pager from '../../shared/ui/surface/Pager';
import Panel from '../../shared/ui/surface/Panel';
import SectionHead from '../../shared/ui/surface/SectionHead';
import { useCursorPages } from '../../shared/ui/surface/useCursorPages';
import { readIntel } from './intelClient';
import { REVIEW_TONE, REVIEW_WORD, recordKindOf } from './intelScreensModel';
import { IntelSkeleton, IntelUnavailable } from './intelStates';
import { useIntelTime } from './useIntelTime';

/** A notice naming the viewer: every decision on a report sends one, and it reaches a filer whose stream carries no `intel_update`. */
const MY_NOTICES = 'app:realtime:notification-update';
/** A review state as the filer reads it: a waiting one says who it waits for. */
const stateWord = (s: IntelReviewState): string => (s === 'unverified' ? 'Waiting for an officer' : REVIEW_WORD[s]);

/**
 * The filer's page's reports (`intel_my_reports`, intel:create): what the reader filed themselves, newest first, each with the handle they filed it under, when, what came of it and, on a rejected
 * one, the officer's reason. For the filer who opens no file (intel:create without intel:view), where the decision's notice lands. Read again when `moved` changes (they filed one, or Intelligence
 * signalled), on a notice naming them and when the stream returns. A failed read says so.
 */
export default function FilerReports({ moved }: { moved: number }) {
    const { when } = useIntelTime();
    const headRef = useRef<HTMLDivElement>(null);
    const [size, setSize] = useState(25);
    const load = useCallback(async (cursor: string | null) => {
        const d = await readIntel<{ intelMyReports?: IntelMyReport[]; intelMyReportsNext?: string | null }>(`intel_my_reports&limit=${size}${cursor ? `&before=${encodeURIComponent(cursor)}` : ''}`);
        if (!Array.isArray(d.intelMyReports)) throw new Error('intel_my_reports unreadable');
        return { rows: d.intelMyReports, next: d.intelMyReportsNext ?? null };
    }, [size]);
    const pages = useCursorPages<IntelMyReport, string>(load, size);
    const { refresh } = pages;
    const refreshRef = useRef(refresh);
    useEffect(() => { refreshRef.current = refresh; }, [refresh]);
    const movedRef = useRef(moved);
    useEffect(() => {
        if (movedRef.current === moved) return;
        movedRef.current = moved;
        refreshRef.current(true);
    }, [moved]);
    useEffect(() => {
        const again = () => refreshRef.current(true);
        window.addEventListener(MY_NOTICES, again);
        window.addEventListener(REALTIME_RECONNECTED_EVENT, again);
        return () => {
            window.removeEventListener(MY_NOTICES, again);
            window.removeEventListener(REALTIME_RECONNECTED_EVENT, again);
        };
    }, []);
    const first = pages.status === 'loading' && pages.rows.length === 0;
    return (
        <section className="mt-4 w-full max-w-[44rem]" aria-label="Your reports" data-testid="filer-reports">
            <div ref={headRef} tabIndex={-1}><SectionHead as="h3" title="Your reports" /></div>
            {first && <IntelSkeleton rows={3} label="Loading your reports" className="mt-2" />}
            {pages.status === 'ready' && pages.rows.length === 0 && (
                <EmptyNote density="line" className="mt-2" words="Nothing filed yet. What you file shows here, with what came of it." data-testid="filer-reports-empty" />
            )}
            {pages.rows.length > 0 && (
                <Panel padding="none" className="mt-2">
                    <ul key={pages.page} className="divide-y divide-line-2">
                        {pages.rows.map((r) => <ReportItem key={r.id} r={r} when={when} />)}
                    </ul>
                </Panel>
            )}
            {pages.status === 'error' && <IntelUnavailable what={pages.rows.length > 0 ? 'the rest of your reports' : 'your reports'} onRetry={pages.retry} className="mt-2 text-[12px]" testId="filer-reports-unavailable" />}
            {pages.rows.length > 0 && pages.status !== 'error' && (
                <Pager
                    className="mt-3"
                    page={pages.page}
                    pages={null}
                    hasNext={pages.hasOlder}
                    busy={pages.status === 'loading'}
                    noun="reports"
                    nounOne="report"
                    order="newest first"
                    words="time"
                    onPage={(p) => (p > pages.page ? pages.older() : pages.newer())}
                    size={size}
                    onSize={setSize}
                    focusRef={headRef}
                    label="Your reports pages"
                />
            )}
        </section>
    );
}

function ReportItem({ r, when }: { r: IntelMyReport; when: (iso: string) => string }) {
    return (
        <li className="list-none px-4 py-3" data-my-report={r.id}>
            <p className="flex flex-wrap items-center gap-x-2 gap-y-1">
                <MonoLabel size="xs" tone="dim" weight="semibold">{recordKindOf(r.kind, 'local').word}</MonoLabel>
                <MonoLabel size="xs" tone="mute">{`Filed ${when(r.filedAt)}`}</MonoLabel>
                <MonoLabel size="xs" tone={REVIEW_TONE[r.state]} weight="semibold" data-my-report-state={r.state}>{stateWord(r.state)}</MonoLabel>
            </p>
            <p className="mt-1 text-[13px] font-semibold leading-snug text-ink break-words">{r.handle}</p>
            {r.state === 'rejected' && r.reason && <p className="mt-1 text-[12.5px] leading-snug text-ink-2 break-words" data-testid="filer-report-reason">{`Why it was rejected: ${r.reason}`}</p>}
        </li>
    );
}
