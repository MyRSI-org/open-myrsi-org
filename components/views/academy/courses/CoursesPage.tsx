import React, { useCallback, useEffect, useId, useRef, useState } from 'react';
import { useAuth, useFormatDate } from '../../../../contexts/AuthContext';
import { useNavActions } from '../../../../contexts/useNavActions';
import apiService from '../../../../services/apiService';
import { FilterBar, Pager, RowTable, Segmented, StatusChip, useCursorPages, usePageSize, type Column } from '../../../shared/ui';
import { ACADEMY_STAGES, type AcademyCourseRow } from '../../../../lib/academyReads';
import type { CourseStage } from '../../../../lib/academy';
import { AcademySkeleton, AcademyUnavailable } from '../learning/learningParts';
import { CATALOGUE_SEARCH_MAX, DELIVERY_QUICK_WORDS, accessWords, catalogueSearchProblem } from '../learning/learningModel';
import NewCourseDialog from './NewCourseDialog';
import {
    ACCESS_CHOICES, ACCESS_FACET_WORDS, COURSES_SIZES, NO_COURSES_FILTER, SORT_WORDS, STAGE_WORDS, coursesQuery, isCourseSort,
    isCoursesFiltered, isStageChoice, landCoursesPage, nextStepWords, phaseOfStage, stageTotal, type AccessChoice, type CoursesFilter,
} from './coursesModel';

/**
 * Courses, in the kit's list pattern: `academy_courses` on the kit FilterBar (the title search first; the stage partition as
 * the counted quick row, Draft · In review · Published · Running · Archived, each count exact from the server under the
 * search and the Access facet; Access as a facet; the sort as the square view control), the kit RowTable (the course, its
 * stage, how it runs, who can get on it, what comes next) and the kit Pager on the server's cursor, its total the
 * partition's exact count. Every filter runs in SQL, so the page holds. A skeleton before page 1 lands, Unavailable in words
 * with Try again when it could not be read, "none" only on a read that succeeded. A row opens the course's workspace on the
 * phase its stage is in. New course (the header's one verb, the shell's) opens the form here.
 */
const SEARCH_DELAY_MS = 300;
const partitionKey = (f: CoursesFilter) => `${f.q.trim()}|${f.access ?? ''}`;
const statusOf = (err: unknown): number | null => {
    const s = (err as { status?: unknown } | null)?.status;
    return typeof s === 'number' ? s : null;
};

export default function CoursesPage({ creating, onCreatingDone }: { creating: boolean; onCreatingDone: () => void }) {
    const { openAcademy } = useNavActions();
    const { hasPermission } = useAuth();
    const fmt = useFormatDate();
    const canManage = hasPermission('academy:manage');
    const headRef = useRef<HTMLHeadingElement>(null);
    const problemId = useId();
    const [filter, setFilter] = useState<CoursesFilter>(NO_COURSES_FILTER);
    const [typed, setTyped] = useState('');
    const typedProblem = catalogueSearchProblem(typed);
    useEffect(() => {
        if (typedProblem) return undefined;
        const t = setTimeout(() => setFilter((f) => (f.q === typed ? f : { ...f, q: typed })), SEARCH_DELAY_MS);
        return () => clearTimeout(t);
    }, [typed, typedProblem]);

    const [size, setSize] = usePageSize('academy-courses', COURSES_SIZES);
    const queryKey = `${JSON.stringify(filter)}|${size}`;
    // The partition's counts ride every page, read under the search and Access (never the stage, the sort or the size), so
    // they are this list's only while those two are the ones they were read under.
    const base = partitionKey(filter);
    const [counts, setCounts] = useState<{ base: string; counts: Record<CourseStage, number> } | null>(null);
    const load = useCallback(async (cursor: string | null) => {
        const page = landCoursesPage(await apiService.getStateSubset(coursesQuery(filter, size, cursor)));
        if (!page) throw new Error('academy_courses: not the read');
        setCounts({ base: partitionKey(filter), counts: page.counts });
        return { rows: page.rows, next: page.next };
    }, [filter, size]);
    const pages = useCursorPages<AcademyCourseRow, string>(load, queryKey, { query: 'academy_courses', params: queryKey });
    const partition = counts !== null && counts.base === base ? counts.counts : null;

    const rows = pages.rows;
    const failedFirst = pages.status === 'error' && rows.length === 0;
    const refusal = pages.status === 'error' && statusOf(pages.error) === 400 ? "These filters couldn't be used. Clear them to see every course." : null;
    const filtered = isCoursesFiltered(filter);
    const clearAll = () => { setTyped(''); setFilter((f) => ({ ...NO_COURSES_FILTER, sort: f.sort })); };
    const total = partition ? stageTotal(partition, filter.stage) : null;
    const open = (row: AcademyCourseRow) => openAcademy(null, { record: { kind: 'course', id: row.id, phase: phaseOfStage(row.stage) } });

    const columns: Column<AcademyCourseRow>[] = [
        {
            key: 'course', header: 'Course', width: 'minmax(0,2.4fr)', phone: true,
            render: (c) => (
                <span className="flex min-w-0 flex-col gap-0.5">
                    <span className="truncate text-[13.5px] font-semibold text-ink" data-testid="course-row-title">{c.title}</span>
                    {c.award && <span className="truncate text-[11.5px] text-mute">{`Awards ${c.award.name}`}</span>}
                </span>
            ),
        },
        { key: 'stage', header: 'Stage', width: '120px', phone: true, render: (c) => <StatusChip word={STAGE_WORDS[c.stage]} size="sm" data-testid="course-row-stage" /> },
        { key: 'delivery', header: 'How it runs', width: 'minmax(0,1fr)', hideBelow: 'md', render: (c) => <span className="text-[12.5px] text-ink-2">{DELIVERY_QUICK_WORDS[c.delivery]}</span> },
        { key: 'access', header: 'Who can get on it', width: 'minmax(0,1.3fr)', hideBelow: 'lg', render: (c) => <span className="text-[12.5px] text-ink-2">{accessWords(c.access)}</span> },
        { key: 'next', header: 'Next', width: 'minmax(0,1.3fr)', hideBelow: 'md', render: (c) => <span className="text-[12.5px] text-ink-2" data-testid="course-row-next">{nextStepWords(c, canManage)}</span> },
        { key: 'updated', header: 'Changed', width: '110px', hideBelow: 'xl', render: (c) => <span className="font-mono text-[11.5px] tabular-nums text-mute">{fmt.date(c.updatedAt)}</span> },
    ];

    return (
        <div className="flex flex-col gap-4" data-testid="academy-courses">
            <div className="flex flex-col gap-2">
                <FilterBar
                    label="Filter the courses"
                    search={{
                        value: typed, onChange: setTyped, placeholder: 'Course title', label: 'Search the courses by title',
                        maxLength: CATALOGUE_SEARCH_MAX, invalid: typedProblem !== null, describedBy: problemId,
                    }}
                    quick={{
                        label: 'Stage',
                        options: [
                            { key: 'all', label: 'All', count: partition ? stageTotal(partition, 'all') : null },
                            ...ACADEMY_STAGES.map((s) => ({ key: s, label: STAGE_WORDS[s], count: partition ? partition[s] : null })),
                        ],
                        value: filter.stage,
                        defaultValue: 'all',
                        onChange: (k) => setFilter((f) => ({ ...f, stage: isStageChoice(k) ? k : 'all' })),
                        tone: 'accent',
                    }}
                    facets={[{
                        key: 'access', name: 'Access', icon: 'fa-door-open', value: filter.access,
                        options: ACCESS_CHOICES.map((a) => ({ value: a, label: ACCESS_FACET_WORDS[a] })),
                        onChange: (v: string | number | null) => setFilter((f) => ({ ...f, access: v === 'open' || v === 'gated' ? v as AccessChoice : null })),
                    }]}
                    view={(
                        <Segmented
                            label="Sort the courses"
                            size="sm"
                            options={[
                                { value: 'title', label: SORT_WORDS.title },
                                { value: 'stage', label: SORT_WORDS.stage },
                                { value: 'updated', label: SORT_WORDS.updated },
                            ]}
                            value={filter.sort}
                            onChange={(v) => setFilter((f) => ({ ...f, sort: isCourseSort(v) ? v : 'title' }))}
                        />
                    )}
                    viewLabel="Sort"
                    count={{ shown: total, noun: 'courses', nounOne: 'course', narrowedOnly: true }}
                    onClearAll={clearAll}
                    refreshing={pages.remembered}
                />
                {typedProblem && <p id={problemId} role="alert" className="text-[12px] text-risk" data-testid="courses-search-problem">{typedProblem}</p>}
            </div>

            {failedFirst && (
                <div className="rounded-[11px] border border-line bg-panel">
                    {refusal
                        ? <p role="status" className="px-4 py-3.5 text-[12.5px] text-mute" data-testid="courses-refused">{refusal}</p>
                        : <AcademyUnavailable what="the courses" onRetry={pages.retry} data-testid="courses-unavailable" />}
                </div>
            )}
            {pages.status === 'loading' && rows.length === 0 && (
                <div className="rounded-[11px] border border-line bg-panel"><AcademySkeleton rows={5} label="Loading the courses" /></div>
            )}
            {pages.status === 'ready' && rows.length === 0 && pages.page === 1 && (
                <p className="animate-rise flex items-center gap-3 rounded-[11px] border border-line bg-panel px-5 py-6 text-[14px] text-mute" data-testid="courses-empty">
                    <i className="fa-solid fa-chalkboard-user text-[16px] text-faint" aria-hidden="true" />
                    {filtered ? 'No courses match.' : 'No courses yet.'}
                </p>
            )}

            {(rows.length > 0 || pages.page > 1) && (
                <section aria-labelledby="academy-courses-head" aria-busy={pages.remembered || undefined} className="flex flex-col gap-3" data-testid="courses-list">
                    <h2 id="academy-courses-head" ref={headRef} tabIndex={-1} className="sr-only">{`Courses, page ${pages.page}`}</h2>
                    <div key={pages.page} className="animate-rise">
                        <RowTable columns={columns} rows={rows} rowKey={(c) => c.id} caption="Courses" onRowClick={open} />
                    </div>
                    {pages.status === 'error' && rows.length > 0 && (
                        <div className="rounded-[11px] border border-line bg-panel">
                            <AcademyUnavailable what="the next page" onRetry={pages.retry} data-testid="courses-older-unavailable" />
                        </div>
                    )}
                    <Pager
                        page={pages.page}
                        pages={total !== null ? Math.max(1, Math.ceil(total / size)) : null}
                        total={total}
                        hasNext={pages.hasOlder}
                        busy={pages.status === 'loading'}
                        refreshing={pages.remembered}
                        noun="courses"
                        nounOne="course"
                        words="pages"
                        onPage={(p) => (p > pages.page ? pages.older() : pages.newer())}
                        size={size}
                        onSize={setSize}
                        sizes={COURSES_SIZES}
                        focusRef={headRef}
                        label="Course pages"
                    />
                </section>
            )}

            <NewCourseDialog open={creating} onClose={onCreatingDone} />
        </div>
    );
}
