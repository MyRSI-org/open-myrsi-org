import React from 'react';
import { PageBar, type PageCrumb } from '../../../shared/ui';
import { ACADEMY_NAV } from '../../../../lib/moduleNav';
import { AcademySkeleton, AcademyUnavailable } from '../learning/learningParts';

/**
 * The Academy record screens' shared parts (the course page, the player): the record page's frame (the kit PageBar, crumbs
 * only, then the one scrolling body) and its loading, gone and failed states (the writes: useRecordAct.ts).
 */
/** A read again after a change failed: the page on screen stays, and says it may be out of date. */
export function AgainFailedLine() {
    return <p role="status" className="mb-3 text-[12.5px] text-warn" data-testid="record-again-failed">{"Couldn't read this page again. What you see may be out of date."}</p>;
}

export function RecordFrame({ crumbs, meta, children, 'data-testid': testId, busy, againFailed = false }: { crumbs: readonly PageCrumb[]; meta?: React.ReactNode; children: React.ReactNode; 'data-testid'?: string; busy?: boolean; againFailed?: boolean }) {
    return (
        <div className="h-full flex flex-col overflow-hidden bg-ground" data-testid={testId} aria-busy={busy ? 'true' : undefined}>
            <PageBar icon={ACADEMY_NAV.icon} crumbs={crumbs} meta={meta} />
            <div className="flex-1 min-h-0 min-w-0 overflow-y-auto overflow-x-hidden custom-scrollbar px-4 py-4 md:px-8 md:py-5">
                {againFailed && <AgainFailedLine />}
                {children}
            </div>
        </div>
    );
}

/** The record before it lands, the ONE 404 in its words, or a read that failed (Unavailable, Try again). */
export function RecordState({ state, what, onRetry }: { state: 'loading' | 'gone' | 'error'; what: string; onRetry: () => void }) {
    if (state === 'loading') {
        return <div className="rounded-[11px] border border-line bg-panel"><AcademySkeleton rows={4} label={`Loading ${what}`} /></div>;
    }
    if (state === 'gone') {
        return <p className="py-10 text-[15px] font-semibold text-ink" data-testid="academy-record-gone">That is no longer available.</p>;
    }
    return (
        <div className="rounded-[11px] border border-line bg-panel">
            <AcademyUnavailable what={what} onRetry={onRetry} data-testid="academy-record-unavailable" />
        </div>
    );
}
