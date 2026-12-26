import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useAuth, useFormatDate } from '../../../../contexts/AuthContext';
import { useNavActions } from '../../../../contexts/useNavActions';
import apiService from '../../../../services/apiService';
import { FilterBar, Pager, RowTable, useCursorPages, usePageSize, type Column } from '../../../shared/ui';
import { ACADEMY_PAGE_MAX, ACADEMY_RUN_TABS, type AcademyRunRow } from '../../../../lib/academyReads';
import { academyRunLink } from '../../../../lib/academyLinks';
import { AcademySkeleton, AcademyUnavailable } from '../learning/learningParts';
import { placeClick } from '../record/useRecordAct';
import { seatsTakenWords } from '../workspace/workspaceModel';
import {
    NO_RUNS_FILTER, RUNS_SIZES, RUN_TAB_NONE, RUN_TAB_WORDS, isRunTab, landCourseChoices, landRunsPage, mayRunSession, runsQuery, type RunsFilter,
} from './runModel';

/**
 * Runs, in the kit's list pattern: `academy_runs` on the kit FilterBar (the four tabs as the quick row, Upcoming · Running
 * · Finished · Cancelled, one at a time; the Course facet), the kit RowTable (when, the run and its course, where, the
 * seats taken) and the kit Pager on the server's cursor. Both filters run in SQL, so the page holds. Every dated run's
 * date and seats show; a run opens only for whoever may open it (a Learning Manager, or one of its or its course's
 * instructors: the row's `held`), and reads as text for anyone else, never a link that ends in the ONE 404. A self-paced
 * course's hidden run is never a row (the reader's rule). A skeleton before page 1 lands, Unavailable in words with Try
 * again when it could not be read, "none" only on a read that succeeded.
 */
export default function RunsPage() {
    const { openAcademy } = useNavActions();
    const { hasPermission } = useAuth();
    const fmt = useFormatDate();
    const actor = { canInstruct: hasPermission('academy:instruct'), canManage: hasPermission('academy:manage') };
    const headRef = useRef<HTMLHeadingElement>(null);
    const [filter, setFilter] = useState<RunsFilter>(NO_RUNS_FILTER);
    const [size, setSize] = usePageSize('academy-runs', RUNS_SIZES);
    const queryKey = `${JSON.stringify(filter)}|${size}`;
    const load = useCallback(async (cursor: string | null) => {
        const page = landRunsPage(await apiService.getStateSubset(runsQuery(filter, size, cursor)));
        if (!page) throw new Error('academy_runs: not the read');
        return { rows: page.rows, next: page.next };
    }, [filter, size]);
    const pages = useCursorPages<AcademyRunRow, string>(load, queryKey, { query: 'academy_runs', params: queryKey });

    // The Course facet's choices: the courses this viewer's Courses list reads, A to Z, its first page. A read that fails
    // offers no facet (the tabs still filter), never a facet with nothing in it.
    const [courses, setCourses] = useState<Array<{ id: string; title: string }> | null>(null);
    useEffect(() => {
        let live = true;
        apiService.getStateSubset(`academy_courses&limit=${ACADEMY_PAGE_MAX}&sort=title`).then(
            (raw: unknown) => { if (live) setCourses(landCourseChoices(raw)); },
            () => { if (live) setCourses(null); },
        );
        return () => { live = false; };
    }, []);

    const rows = pages.rows;
    const failedFirst = pages.status === 'error' && rows.length === 0;
    const opens = (r: AcademyRunRow) => mayRunSession(actor, r.held);
    const open = (r: AcademyRunRow) => openAcademy(null, { record: { kind: 'run', id: r.id } });
    const columns: Column<AcademyRunRow>[] = [
        {
            key: 'when', header: 'When', width: '170px', phone: true,
            render: (r) => <span className="font-mono text-[12px] tabular-nums text-ink-2">{r.startsAt ? fmt(r.startsAt) : 'No date yet'}</span>,
        },
        {
            key: 'run', header: 'Run', width: 'minmax(0,2.2fr)', phone: true,
            render: (r) => (
                <span className="flex min-w-0 flex-col gap-0.5">
                    {opens(r)
                        ? <a href={academyRunLink(r.id)} onClick={placeClick(() => open(r))} className="truncate text-[13.5px] font-semibold text-ink hover:text-accent focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-accent-line" data-testid="run-row-open">{r.title}</a>
                        : <span className="truncate text-[13.5px] font-semibold text-ink" data-testid="run-row-title">{r.title}</span>}
                    <span className="truncate text-[11.5px] text-mute">{r.courseTitle}</span>
                </span>
            ),
        },
        { key: 'where', header: 'Where', width: 'minmax(0,1fr)', hideBelow: 'md', render: (r) => <span className="text-[12.5px] text-ink-2">{r.location ?? 'No place set'}</span> },
        { key: 'seats', header: 'Seats', width: '140px', phone: true, render: (r) => <span className="text-[12.5px] text-ink-2" data-testid="run-row-seats">{seatsTakenWords(r)}</span> },
    ];

    return (
        <div className="flex flex-col gap-4" data-testid="academy-runs">
            <FilterBar
                label="Filter the runs"
                quick={{
                    label: 'Runs',
                    options: ACADEMY_RUN_TABS.map((t) => ({ key: t, label: RUN_TAB_WORDS[t], count: null })),
                    value: filter.tab,
                    defaultValue: 'upcoming',
                    onChange: (k) => setFilter((f) => ({ ...f, tab: isRunTab(k) ? k : 'upcoming' })),
                    tone: 'accent',
                }}
                facets={courses && courses.length > 0 ? [{
                    key: 'course', name: 'Course', icon: 'fa-chalkboard-user', value: filter.courseId,
                    options: courses.map((c) => ({ value: c.id, label: c.title })),
                    onChange: (v: string | number | null) => setFilter((f) => ({ ...f, courseId: typeof v === 'string' ? v : null })),
                }] : []}
                onClearAll={() => setFilter(NO_RUNS_FILTER)}
                refreshing={pages.remembered}
            />

            {failedFirst && (
                <div className="rounded-[11px] border border-line bg-panel">
                    <AcademyUnavailable what="the runs" onRetry={pages.retry} data-testid="runs-unavailable" />
                </div>
            )}
            {pages.status === 'loading' && rows.length === 0 && (
                <div className="rounded-[11px] border border-line bg-panel"><AcademySkeleton rows={5} label="Loading the runs" /></div>
            )}
            {pages.status === 'ready' && rows.length === 0 && pages.page === 1 && (
                <p className="animate-rise flex items-center gap-3 rounded-[11px] border border-line bg-panel px-5 py-6 text-[14px] text-mute" data-testid="runs-empty">
                    <i className="fa-solid fa-users-rectangle text-[16px] text-faint" aria-hidden="true" />
                    {filter.courseId ? 'No runs match.' : RUN_TAB_NONE[filter.tab]}
                </p>
            )}

            {(rows.length > 0 || pages.page > 1) && (
                <section aria-labelledby="academy-runs-head" aria-busy={pages.remembered || undefined} className="flex flex-col gap-3" data-testid="runs-list">
                    <h2 id="academy-runs-head" ref={headRef} tabIndex={-1} className="sr-only">{`${RUN_TAB_WORDS[filter.tab]} runs, page ${pages.page}`}</h2>
                    <div key={pages.page} className="animate-rise">
                        <RowTable columns={columns} rows={rows} rowKey={(r) => r.id} caption="Runs" />
                    </div>
                    {pages.status === 'error' && rows.length > 0 && (
                        <div className="rounded-[11px] border border-line bg-panel">
                            <AcademyUnavailable what="the next page" onRetry={pages.retry} data-testid="runs-older-unavailable" />
                        </div>
                    )}
                    <Pager
                        page={pages.page}
                        pages={null}
                        hasNext={pages.hasOlder}
                        busy={pages.status === 'loading'}
                        refreshing={pages.remembered}
                        noun="runs"
                        nounOne="run"
                        words="pages"
                        onPage={(p) => (p > pages.page ? pages.older() : pages.newer())}
                        size={size}
                        onSize={setSize}
                        sizes={RUNS_SIZES}
                        focusRef={headRef}
                        label="Run pages"
                    />
                </section>
            )}
        </div>
    );
}
