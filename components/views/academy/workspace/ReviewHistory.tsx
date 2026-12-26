import React, { useCallback, useRef } from 'react';
import { useFormatDate } from '../../../../contexts/AuthContext';
import apiService from '../../../../services/apiService';
import { Pager, useCursorPages } from '../../../shared/ui';
import { cx } from '../../../shared/ui/surface/cx';
import { AcademyCard, AcademyUnavailable, PersonChip } from '../learning/learningParts';
import { landStaff, reviewWords, type CourseStaff, type ReviewRow } from './workspaceModel';

/**
 * The review decisions on a curriculum (Academy 1h: "every review decision on this curriculum"). Record holds the full
 * history, keyset-paged at the server's 20 (`reviews_before`); Build shows only the latest while it matters (a course
 * returned, or back in review: `latestReviewShown`).
 */
export function ReviewLine({ row: r }: { row: ReviewRow }) {
    const fmt = useFormatDate();
    return (
        <li className="flex items-start gap-3 px-4 py-3" data-testid="review-row">
            {/* Its Returned is kit handed back on time (ok); a curriculum sent back is the warn tag 1h draws. */}
            <span data-testid="review-decision" className={cx('mt-0.5 shrink-0 rounded-[4px] border px-1.5 py-1 font-mono text-[9.5px] font-semibold uppercase tracking-[0.08em]',
                r.decision === 'rejected' ? 'border-warn/30 text-warn' : r.decision === 'approved' ? 'border-ok/30 text-ok' : 'border-line text-mute')}>
                {reviewWords(r.decision)}
            </span>
            <span className="flex min-w-0 flex-1 flex-col gap-1">
                {r.note && <q data-capture="classified" className="text-[12.5px] italic leading-relaxed text-ink-2 wrap-break-word">{r.note}</q>}
                <span className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[11.5px] text-mute">
                    {r.by ? <PersonChip person={r.by} /> : <span>Unknown</span>}
                    <span className="font-mono tabular-nums">{fmt.date(r.at)}</span>
                </span>
            </span>
        </li>
    );
}

/** Build's one decision: the latest return and its note, while the authors work on it or it waits in review again. */
export function LatestReview({ row }: { row: ReviewRow }) {
    return (
        <AcademyCard title="Latest decision" icon="fa-clock-rotate-left" data-testid="latest-review">
            <ul><ReviewLine row={row} /></ul>
        </AcademyCard>
    );
}

export default function ReviewHistory({ courseId, first }: { courseId: string; first: CourseStaff['build']['reviews'] }) {
    const headRef = useRef<HTMLHeadingElement>(null);
    // Page 1 is the record's own; an older page reads the record again past the last decision shown.
    const load = useCallback(async (cursor: string | null) => {
        if (cursor === null) return { rows: first.rows, next: first.next };
        const staff = landStaff(await apiService.getStateSubset(`academy_course&id=${encodeURIComponent(courseId)}&reviews_before=${encodeURIComponent(cursor)}`));
        if (staff === null || staff === 'bad') throw new Error('academy_course: not the read');
        return { rows: staff.build.reviews.rows, next: staff.build.reviews.next };
    }, [courseId, first]);
    const pages = useCursorPages<ReviewRow, string>(load, first);
    const rows = pages.rows;
    return (
        <div className="flex min-w-0 flex-col">
        <AcademyCard title="Review history" icon="fa-clock-rotate-left" data-testid="review-history">
            <h3 ref={headRef} tabIndex={-1} className="sr-only">{`Review history, page ${pages.page}`}</h3>
            {rows.length === 0 && pages.status === 'ready' && <p className="px-4 py-3.5 text-[12.5px] text-mute" data-testid="reviews-none">No decisions yet.</p>}
            {rows.length > 0 && (
                <ol key={pages.page} className="animate-rise divide-y divide-line-2">
                    {rows.map((r) => <ReviewLine key={r.id} row={r} />)}
                </ol>
            )}
            {pages.status === 'error' && <AcademyUnavailable what="the older decisions" onRetry={pages.retry} data-testid="reviews-older-unavailable" />}
        </AcademyCard>
        {(pages.hasOlder || pages.page > 1) && (
            <Pager page={pages.page} pages={null} total={null} hasNext={pages.hasOlder} busy={pages.status === 'loading'} noun="decisions" nounOne="decision"
                words="time" onPage={(p) => (p > pages.page ? pages.older() : pages.newer())} focusRef={headRef} label="Review history pages" className="mt-3" />
        )}
        </div>
    );
}
