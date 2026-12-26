import React, { useCallback, useEffect, useId, useRef, useState } from 'react';
import { useNavActions } from '../../../../contexts/useNavActions';
import apiService from '../../../../services/apiService';
import { FilterBar, Pager, useCursorPages, usePageSize } from '../../../shared/ui';
import { cx } from '../../../shared/ui/surface/cx';
import { ACADEMY_DELIVERIES } from '../../../../lib/academy';
import type { AcademyCatalogueRow } from '../../../../lib/academyReads';
import { AcademySkeleton, AcademyUnavailable } from './learningParts';
import { useAcademyLiveRelay } from '../record/useAcademyRecord';
import { ACADEMY_CATALOGUE_EVENT } from '../shell/academyShellModel';
import {
    CATALOGUE_SEARCH_MAX, CATALOGUE_SIZES, DELIVERY_QUICK_WORDS, NO_CATALOGUE_FILTER, accessWords, catalogueQuery, catalogueSearchProblem,
    durationShortWords, isCatalogueFiltered, isDeliveryChoice, landCataloguePage, meetsWords, type CatalogueFilter,
} from './learningModel';

/**
 * The Catalogue, in the kit's list pattern: `academy_catalogue` (published courses, keyset by title) on the kit FilterBar
 * (the search first, on the title; How you take it as the quick row: Together, Alone, Just an assessment, each filtered
 * in SQL so the page's meta holds; no count the read does not carry), cards (the title, how long, what it awards, whether
 * you meet its bar, who may take a seat) and the kit Pager on the server's cursor. A skeleton before page 1 lands,
 * Unavailable with Try again when it could not be read, "none" only on a read that succeeded. A card opens the course's
 * page.
 */
const SEARCH_DELAY_MS = 300;
const statusOf = (err: unknown): number | null => {
    const s = (err as { status?: unknown } | null)?.status;
    return typeof s === 'number' ? s : null;
};

/** The base catalogue relay (academy:view alone hears it). */
const CATALOGUE_EVENTS = [ACADEMY_CATALOGUE_EVENT] as const;

export default function CataloguePage() {
    const { openAcademy } = useNavActions();
    const headRef = useRef<HTMLHeadingElement>(null);
    const problemId = useId();
    const [filter, setFilter] = useState<CatalogueFilter>(NO_CATALOGUE_FILTER);
    const [typed, setTyped] = useState('');
    const typedProblem = catalogueSearchProblem(typed);
    useEffect(() => {
        if (typedProblem) return undefined;
        const t = setTimeout(() => setFilter((f) => (f.q === typed ? f : { ...f, q: typed })), SEARCH_DELAY_MS);
        return () => clearTimeout(t);
    }, [typed, typedProblem]);

    const [size, setSize] = usePageSize('academy-catalogue', CATALOGUE_SIZES);
    const queryKey = `${JSON.stringify(filter)}|${size}`;
    const load = useCallback(async (cursor: string | null) => {
        const page = landCataloguePage(await apiService.getStateSubset(catalogueQuery(filter, size, cursor)));
        if (!page) throw new Error('academy_catalogue: not the read');
        return { rows: page.rows, next: page.next };
    }, [filter, size]);
    const pages = useCursorPages<AcademyCatalogueRow, string>(load, queryKey);
    // A course published, archived or edited reads page 1 again in place (a later page keeps what it shows).
    useAcademyLiveRelay(pages.refresh, CATALOGUE_EVENTS);

    const rows = pages.rows;
    const failedFirst = pages.status === 'error' && rows.length === 0;
    const refusal = pages.status === 'error' && statusOf(pages.error) === 400 ? "These filters couldn't be used. Clear them to see every course." : null;
    const filtered = isCatalogueFiltered(filter);
    const clearAll = () => { setTyped(''); setFilter(NO_CATALOGUE_FILTER); };

    return (
        <div className="flex flex-col gap-4" data-testid="academy-catalogue">
            <div className="flex flex-col gap-2">
                <FilterBar
                    label="Filter the catalogue"
                    search={{
                        value: typed, onChange: setTyped, placeholder: 'Course title', label: 'Search the catalogue by course title',
                        maxLength: CATALOGUE_SEARCH_MAX, invalid: typedProblem !== null, describedBy: problemId,
                    }}
                    quick={{
                        label: 'How you take it',
                        options: [
                            { key: 'all', label: 'All', count: null },
                            ...ACADEMY_DELIVERIES.map((d) => ({ key: d, label: DELIVERY_QUICK_WORDS[d], count: null })),
                        ],
                        value: filter.delivery,
                        defaultValue: 'all',
                        onChange: (k) => setFilter((f) => ({ ...f, delivery: isDeliveryChoice(k) ? k : 'all' })),
                        tone: 'accent',
                    }}
                    count={{ shown: null, noun: 'courses', nounOne: 'course', order: 'A to Z', narrowedOnly: true }}
                    onClearAll={clearAll}
                />
                {typedProblem && <p id={problemId} role="alert" className="text-[12px] text-risk" data-testid="catalogue-search-problem">{typedProblem}</p>}
            </div>

            {failedFirst && (
                <div className="rounded-[11px] border border-line bg-panel">
                    {refusal
                        ? <p role="status" className="px-4 py-3.5 text-[12.5px] text-mute" data-testid="catalogue-refused">{refusal}</p>
                        : <AcademyUnavailable what="the catalogue" onRetry={pages.retry} data-testid="catalogue-unavailable" />}
                </div>
            )}
            {pages.status === 'loading' && rows.length === 0 && (
                <div className="rounded-[11px] border border-line bg-panel"><AcademySkeleton rows={5} label="Loading the catalogue" /></div>
            )}
            {pages.status === 'ready' && rows.length === 0 && pages.page === 1 && (
                <p className="animate-rise flex items-center gap-3 rounded-[11px] border border-line bg-panel px-5 py-6 text-[14px] text-mute" data-testid="catalogue-empty">
                    <i className="fa-solid fa-book-open-reader text-[16px] text-faint" aria-hidden="true" />
                    {filtered ? 'No courses match.' : 'No courses are published yet.'}
                </p>
            )}

            {(rows.length > 0 || pages.page > 1) && (
                <section aria-labelledby="academy-catalogue-head" className="flex flex-col gap-3" data-testid="catalogue-list">
                    <h2 id="academy-catalogue-head" ref={headRef} tabIndex={-1} className="sr-only">{`Courses, page ${pages.page}`}</h2>
                    <ul key={pages.page} className="animate-rise grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
                        {rows.map((c) => <CourseCard key={c.id} c={c} onOpen={() => openAcademy(null, { record: { kind: 'course', id: c.id } })} />)}
                    </ul>
                    {pages.status === 'error' && rows.length > 0 && (
                        <div className="rounded-[11px] border border-line bg-panel">
                            <AcademyUnavailable what="the next page" onRetry={pages.retry} data-testid="catalogue-older-unavailable" />
                        </div>
                    )}
                    <Pager
                        page={pages.page}
                        pages={null}
                        total={null}
                        hasNext={pages.hasOlder}
                        busy={pages.status === 'loading'}
                        noun="courses"
                        nounOne="course"
                        words="pages"
                        onPage={(p) => (p > pages.page ? pages.older() : pages.newer())}
                        size={size}
                        onSize={setSize}
                        sizes={CATALOGUE_SIZES}
                        focusRef={headRef}
                        label="Catalogue pages"
                    />
                </section>
            )}
            {!failedFirst && (rows.length > 0 || pages.status === 'ready') && (
                <p className="text-[11.5px] leading-relaxed text-faint" data-testid="catalogue-foot">The Academy trains members.</p>
            )}
        </div>
    );
}

function CourseCard({ c, onOpen }: { c: AcademyCatalogueRow; onOpen: () => void }) {
    const short = c.meets !== undefined && c.meets.met < c.meets.of;
    return (
        <li className="min-w-0" data-testid="catalogue-card">
            <button
                type="button"
                onClick={onOpen}
                className="group flex h-full w-full min-w-0 flex-col gap-3 rounded-[11px] border border-line bg-panel px-4 py-4 text-left transition-colors hover:border-line-strong focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-accent-line"
            >
                <span className="flex min-w-0 items-start gap-3">
                    <i className={`fa-solid ${c.icon?.trim() || 'fa-graduation-cap'} mt-0.5 text-[14px] text-accent`} aria-hidden="true" />
                    <span className="flex min-w-0 flex-1 flex-col gap-1">
                        <span className="text-[14px] font-semibold leading-snug text-ink wrap-break-word group-hover:text-accent">{c.title}</span>
                        {c.description && <span className="line-clamp-2 text-[12px] leading-relaxed text-mute">{c.description}</span>}
                    </span>
                </span>
                <span className="flex flex-wrap gap-x-3.5 gap-y-1.5 text-[11.5px] text-ink-2">
                    <span data-testid="card-delivery"><i className="fa-solid fa-people-group mr-1.5 text-[10px] text-faint" aria-hidden="true" />{DELIVERY_QUICK_WORDS[c.delivery]}</span>
                    <span data-testid="card-duration"><i className="fa-solid fa-clock mr-1.5 text-[10px] text-faint" aria-hidden="true" />{durationShortWords(c.duration)}</span>
                    {c.award && <span data-testid="card-award"><i className="fa-solid fa-award mr-1.5 text-[10px] text-faint" aria-hidden="true" />{`Awards ${c.award.name}`}</span>}
                </span>
                <span className="mt-auto flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-line-2 pt-2.5 text-[11.5px]">
                    {c.meets && <span data-testid="card-meets" className={cx('font-semibold', short ? 'text-warn' : 'text-ok')}>{meetsWords(c.meets)}</span>}
                    <span className="text-mute" data-testid="card-access">{accessWords(c.access)}</span>
                </span>
            </button>
        </li>
    );
}
