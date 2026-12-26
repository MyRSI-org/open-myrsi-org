import React, { useCallback, useEffect, useId, useRef, useState } from 'react';
import { useFormatDate } from '../../../../contexts/AuthContext';
import { useNow } from '../../../../hooks/useNow';
import apiService from '../../../../services/apiService';
import { Chip, FilterBar, MemberChip, Pager, RowTable, useCursorPages, usePageSize, type BarFacet, type Column } from '../../../shared/ui';
import { GOVERNMENT_UPDATE_EVENT, type GovernmentUpdateDetail } from '../../../../lib/governmentRealtime';
import { JUSTICE_CASE_KINDS, type JusticeCaseKind } from '../../../../lib/justice';
import { CASE_STAGES, type CaseStage, type GovCaseRow } from '../../../../lib/justiceReads';
import { GOV_LIST_SEARCH_MAX, searchProblem } from '../shell/govList';
import { BlockSkeleton, Unavailable } from '../shell/states';
import { Parties } from './JusticeLists';
import {
    KIND_WORDS, NO_CASES_FILTER, SHOW_TRIAL_WORDS, STAGE_TONE, STAGE_WORDS, caseTitle, casesQuery, chipOf, isCasesFiltered, justiceListRelayed, landCaseCounts,
    landCasesPage, type CasesFilter,
} from './justiceModel';

/**
 * Cases, in the kit's list pattern as the Casework register and Intelligence's Index are: `gov_cases` on the kit FilterBar
 * (the search first, on the reference and the allegation; the stage quick row as a PARTITION, each case in exactly one
 * pill, counted exactly by the server with the search and kind applied; a Kind facet), ONE panel, a RowTable (reference,
 * kind, the accused or both parties, stage with its days, the bench; under md the reference over "Contested conduct ·
 * bench set · day 9") and the kit Pager on the server's cursor. A skeleton before page 1 lands, Unavailable with Try again
 * when it could not be read, "none" only on a read that succeeded; a count the page did not carry is never drawn. A row
 * opens the case's address. The relay re-reads page 1 on any case or judgment change.
 */
const SEARCH_DELAY_MS = 300;
const DAY_MS = 86_400_000;
const statusOf = (err: unknown): number | null => {
    const s = (err as { status?: unknown } | null)?.status;
    return typeof s === 'number' ? s : null;
};

/** The quick row's own words: Decided is "Decided, actions open" there (its actions still owed). */
const QUICK_WORDS: Readonly<Record<CaseStage, string>> = Object.freeze({ ...STAGE_WORDS, decided: 'Decided, actions open' });

/** "day 9" for a hearing (its first day is day 1), "paused" while Government is off; otherwise the stage's date. */
function stageWhen(r: GovCaseRow, now: number, date: (iso: string) => string): string {
    if (r.stage === 'hearing') {
        if (r.paused) return 'paused';
        const opened = Date.parse(r.openedAt);
        return Number.isFinite(opened) ? `day ${Math.max(0, Math.floor((now - opened) / DAY_MS)) + 1}` : '';
    }
    return date(r.stageSince ?? r.openedAt);
}

export function CasesPage({ onOpenCase }: { onOpenCase: (id: string) => void }) {
    const fmt = useFormatDate();
    const now = useNow(60_000).getTime();
    const headRef = useRef<HTMLHeadingElement>(null);
    const problemId = useId();

    const [filter, setFilter] = useState<CasesFilter>(NO_CASES_FILTER);
    const [typed, setTyped] = useState('');
    const typedProblem = searchProblem(typed);
    useEffect(() => {
        if (typedProblem) return undefined;
        const t = setTimeout(() => setFilter((f) => (f.q === typed ? f : { ...f, q: typed })), SEARCH_DELAY_MS);
        return () => clearTimeout(t);
    }, [typed, typedProblem]);

    const [size, setSize] = usePageSize('gov-cases');
    const queryKey = `${JSON.stringify(filter)}|${size}`;
    // The counts belong to the read that brought them: under a new filter none is drawn until its own page lands.
    const [side, setSide] = useState<{ key: string; counts: Record<CaseStage, number> | null } | null>(null);
    const load = useCallback(async (cursor: string | null) => {
        const raw = await apiService.getStateSubset(casesQuery(filter, size, cursor));
        const page = landCasesPage(raw);
        if (!page) throw new Error('bad page');
        setSide({ key: queryKey, counts: landCaseCounts(raw) });
        return { rows: page.rows, next: page.next };
    }, [filter, size, queryKey]);
    const pages = useCursorPages<GovCaseRow, string>(load, queryKey);
    const { refresh } = pages;
    useEffect(() => {
        const onUpdate = (ev: Event) => {
            if (justiceListRelayed((ev as CustomEvent<GovernmentUpdateDetail>).detail ?? {})) refresh();
        };
        window.addEventListener(GOVERNMENT_UPDATE_EVENT, onUpdate);
        return () => window.removeEventListener(GOVERNMENT_UPDATE_EVENT, onUpdate);
    }, [refresh]);

    const rows = pages.rows;
    const failedFirst = pages.status === 'error' && rows.length === 0;
    const counts = side !== null && side.key === queryKey && !failedFirst ? side.counts : null;
    const all = counts ? CASE_STAGES.reduce((n, s) => n + counts[s], 0) : null;
    const shown = counts ? (filter.stage === 'all' ? all : counts[filter.stage]) : null;
    const filtered = isCasesFiltered(filter);
    const clearAll = () => { setTyped(''); setFilter(NO_CASES_FILTER); };
    const refusal = pages.status === 'error' && statusOf(pages.error) === 400 ? "These filters couldn't be used. Clear them to see every case." : null;

    const facets: BarFacet[] = [{
        key: 'kind', name: 'Kind', icon: 'fa-shapes', value: filter.kind,
        options: JUSTICE_CASE_KINDS.map((k) => ({ value: k, label: KIND_WORDS[k] })),
        onChange: (v) => setFilter((f) => ({ ...f, kind: (JUSTICE_CASE_KINDS as readonly unknown[]).includes(v) ? v as JusticeCaseKind : null })),
    }];

    const columns: Column<GovCaseRow>[] = [
        {
            key: 'case', header: 'Case', width: 'minmax(0,1.1fr)', phone: true,
            render: (r) => (
                <span className="flex min-w-0 flex-col gap-0.5">
                    <span className="flex items-center gap-1.5 font-mono text-[12.5px] font-semibold text-ink">
                        {caseTitle(r.ref)}
                        {r.closed && <i className="fa-solid fa-lock text-[10px] text-faint" title="Closed hearing" aria-label="Closed hearing" />}
                    </span>
                    <span className="truncate text-[11.5px] text-mute md:hidden" data-testid="case-row-line">
                        {/* The stage chip sits beside it in the phone pair, so the line says the bench only while it hears. */}
                        {[KIND_WORDS[r.kind], r.stage === 'hearing' ? (r.bench.length > 0 ? 'bench set' : 'no bench yet') : null, stageWhen(r, now, fmt.date)].filter(Boolean).join(' · ')}
                    </span>
                </span>
            ),
        },
        { key: 'kind', header: 'Kind', width: 'minmax(0,1.25fr)', hideBelow: 'md', inRegion: false, render: (r) => <span className="text-ink-2">{KIND_WORDS[r.kind]}</span> },
        {
            key: 'parties', header: 'Accused or parties', width: 'minmax(0,1.6fr)', hideBelow: 'md', inRegion: false,
            render: (r) => <Parties accused={r.accused} otherParty={r.otherParty} subject={r.subject} />,
        },
        {
            key: 'stage', header: 'Stage', width: '150px', phone: true,
            render: (r) => (
                <span className="inline-flex flex-col items-start gap-1">
                    <Chip tone={STAGE_TONE[r.stage]} size="sm" dot>{STAGE_WORDS[r.stage]}</Chip>
                    <span className="hidden font-mono text-[11px] text-faint md:block">{stageWhen(r, now, fmt.date)}</span>
                </span>
            ),
        },
        {
            key: 'bench', header: 'Bench', width: 'minmax(0,1.3fr)', hideBelow: 'lg', inRegion: false,
            render: (r) => (r.bench.length === 0
                ? <span className="text-[12px] text-faint">No bench yet</span>
                : (
                    <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
                        {r.bench.map((p) => {
                            const chip = chipOf(p);
                            return chip ? <MemberChip key={p.id} person={chip} density="inline" link="none" peek={false} className="min-w-0" /> : null;
                        })}
                    </span>
                )),
        },
    ];

    return (
        <div className="flex flex-col gap-4" data-testid="justice-cases">
            <div className="flex flex-col gap-2">
                <FilterBar
                    label="Filter cases"
                    search={{
                        value: typed, onChange: setTyped, placeholder: 'Reference or allegation', label: 'Search cases by reference or allegation',
                        maxLength: GOV_LIST_SEARCH_MAX, invalid: typedProblem !== null, describedBy: problemId,
                    }}
                    facets={facets}
                    quick={{
                        label: 'Filter by stage',
                        options: [
                            { key: 'all', label: 'All', count: all },
                            ...CASE_STAGES.map((s) => ({ key: s, label: QUICK_WORDS[s], count: counts ? counts[s] : null })),
                        ],
                        value: filter.stage,
                        defaultValue: 'all',
                        onChange: (k) => setFilter((f) => ({ ...f, stage: (CASE_STAGES as readonly string[]).includes(k) ? k as CaseStage : 'all' })),
                        tone: (k) => (k === 'hearing' ? 'warn' : 'accent'),
                        phoneMenu: 'Stage',
                    }}
                    count={{ shown, total: all, noun: 'cases', nounOne: 'case', order: 'newest first', narrowedOnly: true }}
                    onClearAll={clearAll}
                />
                {typedProblem && <p id={problemId} role="alert" className="text-[12px] text-risk" data-testid="cases-search-problem">{typedProblem}</p>}
            </div>

            {failedFirst && (
                <div className="rounded-xl border border-line bg-panel px-5 py-4" data-testid="justice-cases-unavailable">
                    <Unavailable what="the cases" words={refusal} onRetry={refusal ? undefined : pages.retry} />
                </div>
            )}
            {pages.status === 'loading' && rows.length === 0 && (
                <BlockSkeleton rows={6} label="Loading the cases" className="rounded-xl border border-line bg-panel p-5" />
            )}
            {pages.status === 'ready' && rows.length === 0 && pages.page === 1 && (
                <p className="animate-rise flex items-center gap-3 rounded-xl border border-line bg-panel px-5 py-6 text-[14px] text-mute" data-testid="justice-cases-empty">
                    <i className="fa-solid fa-building-columns text-[16px] text-faint" aria-hidden="true" />
                    {filtered ? 'No cases match.' : 'No cases have been heard yet.'}
                </p>
            )}

            {(rows.length > 0 || pages.page > 1) && (
                <div className="flex min-w-0 flex-col">
                <section aria-labelledby="justice-cases-head" className="overflow-hidden rounded-xl border border-line bg-panel" data-testid="justice-cases-panel">
                    <h2 id="justice-cases-head" ref={headRef} tabIndex={-1} className="sr-only">{`Cases, page ${pages.page}`}</h2>
                    <RowTable<GovCaseRow>
                        key={pages.page}
                        frame="flush"
                        className="animate-rise"
                        caption="Cases"
                        columns={columns}
                        rows={rows}
                        rowKey={(r) => r.id}
                        onRowClick={(r) => onOpenCase(r.id)}
                        data-testid="justice-cases-list"
                    />
                    {pages.status === 'error' && rows.length > 0 && (
                        <div className="border-t border-line-2 px-4 py-2 md:px-5">
                            <Unavailable what="the next page" words={refusal} onRetry={refusal ? undefined : pages.retry} data-testid="justice-cases-older-unavailable" />
                        </div>
                    )}
                </section>
                <Pager className="mt-3"
                    page={pages.page}
                    pages={null}
                    total={shown}
                    hasNext={pages.hasOlder}
                    busy={pages.status === 'loading'}
                    noun="cases"
                    nounOne="case"
                    words="time"
                    onPage={(p) => (p > pages.page ? pages.older() : pages.newer())}
                    size={size}
                    onSize={setSize}
                    focusRef={headRef}
                    label="Cases pages"
                />
                </div>
            )}
            {!failedFirst && (rows.length > 0 || pages.status === 'ready') && (
                <p className="text-[11.5px] leading-relaxed text-faint" data-testid="cases-show-trial">{SHOW_TRIAL_WORDS}</p>
            )}
        </div>
    );
}
