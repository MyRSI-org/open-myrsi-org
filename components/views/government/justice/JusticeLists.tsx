import React, { useCallback, useEffect, useId, useRef, useState } from 'react';
import { useFormatDate } from '../../../../contexts/AuthContext';
import apiService from '../../../../services/apiService';
import { Chip, FilterBar, MemberChip, Pager, RowTable, useCursorPages, usePageSize, type BarFacet, type ChipTone, type Column } from '../../../shared/ui';
import { GOVERNMENT_UPDATE_EVENT, type GovernmentUpdateDetail } from '../../../../lib/governmentRealtime';
import { JUSTICE_CASE_KINDS, type JusticeCaseKind } from '../../../../lib/justice';
import { JUDGMENT_LIST_FINDINGS, type GovCaseRow, type GovJudgmentRow, type JudgmentListFinding } from '../../../../lib/justiceReads';
import { GOV_LIST_SEARCH_MAX, searchProblem } from '../shell/govList';
import { BlockSkeleton, Unavailable } from '../shell/states';
import { FINDING_WORDS, KIND_WORDS, chipOf, judgmentTitle, justiceListRelayed, landJudgmentsPage, subjectWords } from './justiceModel';
import { FINDING_QUICK_WORDS, NO_JUDGMENTS_FILTER, isJudgmentsFiltered, judgmentsQuery, landJudgmentCounts, type JudgmentsFilter } from './judgmentModel';

/**
 * Judgments, in the kit's list pattern as Cases is (./CasesPage.tsx): `gov_judgments` on the kit FilterBar (the search
 * first, on the reference and the judgment's text; the Finding quick row as a PARTITION, each judgment in exactly one
 * pill, counted exactly by the server with the search and kind applied; a Kind facet), ONE panel, a RowTable (judgment,
 * kind, the accused or both parties, the finding, entered) and the kit Pager on the server's cursor. A skeleton before
 * page 1 lands, Unavailable with Try again when it could not be read, "none" only on a read that succeeded; a count the
 * page did not carry is never drawn. A row opens its record. The relay re-reads page 1 on any case or judgment change (a
 * closed hearing's carries no id). Never on a MemberChip peek, the directory or a public page.
 */
const SEARCH_DELAY_MS = 300;
const statusOf = (err: unknown): number | null => {
    const s = (err as { status?: unknown } | null)?.status;
    return typeof s === 'number' ? s : null;
};

const FINDING_TONE: Readonly<Record<JudgmentListFinding, ChipTone>> = Object.freeze({ not_proven: 'neutral', proven: 'warn', proven_no_sanction: 'accent', lapsed: 'neutral' });

/**
 * The accused, or both parties, as chips (never a link inside a row whose click opens the record), and what a challenge or a
 * removal is about: the order or election alone (a challenge names no member), or the office after the holder.
 */
export function Parties({ accused, otherParty, subject = null }: {
    accused: GovCaseRow['accused']; otherParty: GovCaseRow['otherParty']; subject?: GovCaseRow['subject'];
}) {
    const a = chipOf(accused);
    const b = chipOf(otherParty);
    const about = subject ? subjectWords(subject) : null;
    if (!a && !b && !about) return null;
    return (
        <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
            {a && <MemberChip person={a} density="inline" link="none" peek={false} className="min-w-0" />}
            {a && b && <span className="text-[12px] text-faint">and</span>}
            {b && <MemberChip person={b} density="inline" link="none" peek={false} className="min-w-0" />}
            {about && (a || b) && <span className="text-[12px] text-faint" aria-hidden="true">·</span>}
            {about && <span className="min-w-0 truncate text-[12.5px] text-ink-2" title={about} data-testid="case-row-subject">{about}</span>}
        </span>
    );
}

export function JudgmentsPage({ onOpenJudgment }: { onOpenJudgment: (id: string) => void }) {
    const fmt = useFormatDate();
    const headRef = useRef<HTMLHeadingElement>(null);
    const problemId = useId();

    const [filter, setFilter] = useState<JudgmentsFilter>(NO_JUDGMENTS_FILTER);
    const [typed, setTyped] = useState('');
    const typedProblem = searchProblem(typed);
    useEffect(() => {
        if (typedProblem) return undefined;
        const t = setTimeout(() => setFilter((f) => (f.q === typed ? f : { ...f, q: typed })), SEARCH_DELAY_MS);
        return () => clearTimeout(t);
    }, [typed, typedProblem]);

    const [size, setSize] = usePageSize('gov-judgments');
    const queryKey = `${JSON.stringify(filter)}|${size}`;
    // The counts belong to the read that brought them: under a new filter none is drawn until its own page lands.
    const [side, setSide] = useState<{ key: string; counts: Record<JudgmentListFinding, number> | null } | null>(null);
    const load = useCallback(async (cursor: string | null) => {
        const raw = await apiService.getStateSubset(judgmentsQuery(filter, size, cursor));
        const page = landJudgmentsPage(raw);
        if (!page) throw new Error('bad page');
        setSide({ key: queryKey, counts: landJudgmentCounts(raw) });
        return { rows: page.rows, next: page.next };
    }, [filter, size, queryKey]);
    const pages = useCursorPages<GovJudgmentRow, string>(load, queryKey);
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
    const all = counts ? JUDGMENT_LIST_FINDINGS.reduce((n, f) => n + counts[f], 0) : null;
    const shown = counts ? (filter.finding === 'all' ? all : counts[filter.finding]) : null;
    const filtered = isJudgmentsFiltered(filter);
    const clearAll = () => { setTyped(''); setFilter(NO_JUDGMENTS_FILTER); };
    const refusal = pages.status === 'error' && statusOf(pages.error) === 400 ? "These filters couldn't be used. Clear them to see every judgment." : null;

    const facets: BarFacet[] = [{
        key: 'kind', name: 'Kind', icon: 'fa-shapes', value: filter.kind,
        options: JUSTICE_CASE_KINDS.map((k) => ({ value: k, label: KIND_WORDS[k] })),
        onChange: (v) => setFilter((f) => ({ ...f, kind: (JUSTICE_CASE_KINDS as readonly unknown[]).includes(v) ? v as JusticeCaseKind : null })),
    }];

    const findingChip = (r: GovJudgmentRow) => (
        <Chip tone={r.replaced ? 'neutral' : FINDING_TONE[r.finding]} size="sm">{r.replaced ? 'Replaced on appeal' : FINDING_WORDS[r.finding]}</Chip>
    );
    const columns: Column<GovJudgmentRow>[] = [
        {
            key: 'judgment', header: 'Judgment', width: 'minmax(0,1.1fr)', phone: true,
            render: (r) => (
                <span className="flex min-w-0 flex-col gap-0.5">
                    <span className="font-mono text-[12.5px] font-semibold text-ink">{judgmentTitle(r.ref)}</span>
                    <span className="truncate text-[11.5px] text-mute md:hidden" data-testid="judgment-row-line">
                        {[KIND_WORDS[r.kind], r.isAppeal ? 'on appeal' : null, fmt.date(r.enteredAt)].filter(Boolean).join(' · ')}
                    </span>
                </span>
            ),
        },
        { key: 'kind', header: 'Kind', width: 'minmax(0,1.25fr)', hideBelow: 'md', inRegion: false, render: (r) => <span className="text-ink-2">{r.isAppeal ? `${KIND_WORDS[r.kind]}, on appeal` : KIND_WORDS[r.kind]}</span> },
        {
            key: 'parties', header: 'Accused or parties', width: 'minmax(0,1.6fr)', hideBelow: 'md', inRegion: false,
            render: (r) => <Parties accused={r.accused} otherParty={r.otherParty} />,
        },
        { key: 'finding', header: 'Finding', width: '170px', phone: true, render: findingChip },
        { key: 'entered', header: 'Entered', width: '110px', hideBelow: 'lg', inRegion: false, render: (r) => <span className="font-mono text-[11.5px] text-faint">{fmt.date(r.enteredAt)}</span> },
    ];

    return (
        <div className="flex flex-col gap-4" data-testid="justice-judgments">
            <div className="flex flex-col gap-2">
                <FilterBar
                    label="Filter judgments"
                    search={{
                        value: typed, onChange: setTyped, placeholder: 'Reference or text', label: 'Search judgments by reference or text',
                        maxLength: GOV_LIST_SEARCH_MAX, invalid: typedProblem !== null, describedBy: problemId,
                    }}
                    facets={facets}
                    quick={{
                        label: 'Filter by finding',
                        options: [
                            { key: 'all', label: 'All', count: all },
                            ...JUDGMENT_LIST_FINDINGS.map((f) => ({ key: f, label: FINDING_QUICK_WORDS[f], count: counts ? counts[f] : null })),
                        ],
                        value: filter.finding,
                        defaultValue: 'all',
                        onChange: (k) => setFilter((f) => ({ ...f, finding: (JUDGMENT_LIST_FINDINGS as readonly string[]).includes(k) ? k as JudgmentListFinding : 'all' })),
                        tone: (k) => (k === 'proven' ? 'warn' : 'accent'),
                        phoneMenu: 'Finding',
                    }}
                    count={{ shown, total: all, noun: 'judgments', nounOne: 'judgment', order: 'newest first', narrowedOnly: true }}
                    onClearAll={clearAll}
                />
                {typedProblem && <p id={problemId} role="alert" className="text-[12px] text-risk" data-testid="judgments-search-problem">{typedProblem}</p>}
            </div>

            {failedFirst && (
                <div className="rounded-xl border border-line bg-panel px-5 py-4" data-testid="justice-judgments-unavailable">
                    <Unavailable what="the judgments" words={refusal} onRetry={refusal ? undefined : pages.retry} />
                </div>
            )}
            {pages.status === 'loading' && rows.length === 0 && (
                <BlockSkeleton rows={6} label="Loading the judgments" className="rounded-xl border border-line bg-panel p-5" />
            )}
            {pages.status === 'ready' && rows.length === 0 && pages.page === 1 && (
                <p className="animate-rise flex items-center gap-3 rounded-xl border border-line bg-panel px-5 py-6 text-[14px] text-mute" data-testid="justice-judgments-empty">
                    <i className="fa-solid fa-scroll text-[16px] text-faint" aria-hidden="true" />
                    {filtered ? 'No judgments match.' : 'No judgments have been entered yet.'}
                </p>
            )}

            {(rows.length > 0 || pages.page > 1) && (
                <div className="flex min-w-0 flex-col">
                <section aria-labelledby="justice-judgments-head" className="overflow-hidden rounded-xl border border-line bg-panel" data-testid="justice-judgments-panel">
                    <h2 id="justice-judgments-head" ref={headRef} tabIndex={-1} className="sr-only">{`Judgments, page ${pages.page}`}</h2>
                    <RowTable<GovJudgmentRow>
                        key={pages.page}
                        frame="flush"
                        className="animate-rise"
                        caption="Judgments"
                        columns={columns}
                        rows={rows}
                        rowKey={(r) => r.id}
                        onRowClick={(r) => onOpenJudgment(r.id)}
                        data-testid="justice-judgments-list"
                    />
                    {pages.status === 'error' && rows.length > 0 && (
                        <div className="border-t border-line-2 px-4 py-2 md:px-5">
                            <Unavailable what="the next page" words={refusal} onRetry={refusal ? undefined : pages.retry} data-testid="justice-judgments-older-unavailable" />
                        </div>
                    )}
                </section>
                <Pager className="mt-3"
                    page={pages.page}
                    pages={null}
                    total={shown}
                    hasNext={pages.hasOlder}
                    busy={pages.status === 'loading'}
                    noun="judgments"
                    nounOne="judgment"
                    words="time"
                    onPage={(p) => (p > pages.page ? pages.older() : pages.newer())}
                    size={size}
                    onSize={setSize}
                    focusRef={headRef}
                    label="Judgments pages"
                />
                </div>
            )}
        </div>
    );
}
