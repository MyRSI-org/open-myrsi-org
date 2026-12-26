import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { useAuth, useFormatDate } from '../../../contexts/AuthContext';
import { useGovernment } from '../../../contexts/GovernmentContext';
import { useNow } from '../../../hooks/useNow';
import apiService from '../../../services/apiService';
import { FilterBar, MonoLabel, Pager, StatusChip, useCursorPages, usePageSize } from '../../shared/ui';
import BillStatusChip from './legislation/BillStatusChip';
import { cx } from '../../shared/ui/surface/cx';
import type { GovBillRow, GovStatusCounts, GovStatuteRow } from '../../../lib/governmentReads';
import { GOVERNMENT_UPDATE_EVENT, type GovernmentUpdateDetail } from '../../../lib/governmentRealtime';
import {
    BILL_QUICK, GOV_LIST_SEARCH_MAX, NO_LIST_FILTER, STATUTE_QUICK, countedQuick, hasIdTitleStatus, idListQuery, instrumentsFor, isIdCursor,
    isListFiltered, landPage, landStatusCounts, liveOfficesOf, searchProblem, type ListFilter,
} from './shell/govList';
import { useHeldCounts } from './shell/useHeldCounts';
import { repealReasonWords } from './legislation/billModel';
import BillEditor from './legislation/BillEditor';
import { BlockSkeleton, Unavailable } from './shell/states';

/**
 * Legislation's two pages, each the server's own list (every filter in SQL, so its meta speaks for what is shown), on the
 * kit FilterBar (the search first, the stage quick row as a partition) and ONE list panel ending in the kit Pager (Newer
 * / Older over the server's cursor, 25 / 50 / 100), as the Elections page is: Bills (`gov_bills`) a bill in passage, or
 * one that did not pass; a Draft is its author's alone (in SQL); Statute book (`gov_statutes`) the acts: in force, or
 * repealed and struck through with the act that repealed them and
 *                                 why. No bill is on both.
 * A failed read says so and offers to try again; "nothing here" is said only when the read succeeded. Each row opens the
 * bill's record address. The page's verb is the Legislation header's "New" (the shell's chooser); the bill editor opens
 * here when the chooser picks a bill (a live seat that can propose: never `user.role`; the server decides again).
 */
interface LegislationTabProps {
    onViewLegislation: (legislation: { id: number }) => void;
    /** `bills` (default) or the statute book. */
    scope?: 'bills' | 'statute';
    /** Inside the module shell, whose header names the page and carries its verb. */
    embedded?: boolean;
    /** The shell asked to draft a bill (its chooser picked one); the editor opens here. */
    createOpen?: boolean;
    onCreateClose?: () => void;
    /** Whether this viewer may draft a bill (a live proposing seat). */
    onCanCreate?: (can: boolean) => void;
}

const SEARCH_DELAY_MS = 300;

const statusOf = (err: unknown): number | null => {
    const s = (err as { status?: unknown } | null)?.status;
    return typeof s === 'number' ? s : null;
};

type Row = GovBillRow | GovStatuteRow;

const LegislationTab: React.FC<LegislationTabProps> = ({ onViewLegislation, scope = 'bills', embedded = false, createOpen = false, onCreateClose, onCanCreate }) => {
    const { currentUser, hasPermission } = useAuth();
    const { governmentPositions, governmentPositionHolders } = useGovernment();
    const fmt = useFormatDate();
    const nowMs = useNow().getTime();
    const headRef = useRef<HTMLHeadingElement>(null);
    const problemId = useId();
    const statute = scope === 'statute';
    const quick = statute ? STATUTE_QUICK : BILL_QUICK;
    const noun = statute ? 'acts' : 'bills';

    const offices = useMemo(() => liveOfficesOf(currentUser?.id, governmentPositions, governmentPositionHolders, nowMs),
        [currentUser?.id, governmentPositions, governmentPositionHolders, nowMs]);
    // A bill is drafted from Bills (the statute book holds acts): the statute book never opens the editor.
    const canDraft = !statute && instrumentsFor(offices, hasPermission('gov:manage')).bill;
    useEffect(() => { onCanCreate?.(canDraft); }, [onCanCreate, canDraft]);
    const creating = createOpen && canDraft;
    // "Your drafts" is a proposer's: a member with no proposing seat drafts nothing new (an old draft of theirs stays under All).
    const quickShown = useMemo(() => quick.filter((o) => o.key !== 'drafts' || canDraft), [quick, canDraft]);

    const [chosen, setChosen] = useState<ListFilter>(NO_LIST_FILTER);
    // A pill that left the row (the seat lapsed with Your drafts chosen) reads as All, never a filter nobody can see.
    const filter = useMemo(() => (quickShown.some((o) => o.key === chosen.quick) ? chosen : { ...chosen, quick: 'all' }), [quickShown, chosen]);
    const [typed, setTyped] = useState('');
    const typedProblem = searchProblem(typed);
    useEffect(() => {
        if (typedProblem) return undefined;
        const t = setTimeout(() => setChosen((f) => (f.search === typed ? f : { ...f, search: typed })), SEARCH_DELAY_MS);
        return () => clearTimeout(t);
    }, [typed, typedProblem]);

    const [size, setSize] = usePageSize(statute ? 'gov-statutes' : 'gov-bills');
    // The quick row's exact counts ride the first page, counted under the search (never the pill chosen).
    const countsKey = filter.search.trim();
    const { counts, hold } = useHeldCounts<GovStatusCounts>(countsKey);
    const load = useCallback(async (cursor: number | null) => {
        const subset = statute ? 'gov_statutes' : 'gov_bills';
        const raw: unknown = await apiService.getStateSubset(idListQuery(subset, quick, filter, size, cursor)).catch((e: unknown) => {
            if (cursor === null) hold(countsKey, null);
            throw e;
        });
        const page = landPage<Row, number>(raw, statute ? 'govStatutes' : 'govBills', hasIdTitleStatus as (r: unknown) => r is Row, isIdCursor);
        if (cursor === null) hold(countsKey, page ? landStatusCounts(raw, statute ? 'govStatutesCounts' : 'govBillsCounts') : null);
        if (!page) throw new Error('bad page');
        return { rows: page.rows, next: page.next };
    }, [statute, quick, filter, size, countsKey, hold]);
    const pages = useCursorPages<Row, number>(load, `${scope}|${JSON.stringify(filter)}|${size}`);
    const { refresh } = pages;

    // A change to a bill re-reads page 1 in place; a later page holds still.
    useEffect(() => {
        const onUpdate = (ev: Event) => {
            const d = (ev as CustomEvent<GovernmentUpdateDetail>).detail ?? {};
            if (!d.kind || d.kind === 'bill' || d.kind === 'structure') refresh();
        };
        window.addEventListener(GOVERNMENT_UPDATE_EVENT, onUpdate);
        return () => window.removeEventListener(GOVERNMENT_UPDATE_EVENT, onUpdate);
    }, [refresh]);

    const rows = pages.rows;
    const filtered = isListFiltered(filter);
    const clearAll = () => { setTyped(''); setChosen(NO_LIST_FILTER); };
    const refusal = pages.status === 'error' && statusOf(pages.error) === 400 ? `These filters couldn't be used. Clear them to see every ${statute ? 'act' : 'bill'}.` : null;
    const date = (iso: string | null) => (iso ? fmt.date(iso) : '');

    return (
        <div className="flex flex-col gap-4" data-testid={statute ? 'statute-page' : 'bills-page'}>
            {!embedded && <h2 className="text-[15px] font-semibold text-ink">{statute ? 'Statute book' : 'Bills'}</h2>}

            <div className="flex flex-col gap-2">
                <FilterBar
                    label={statute ? 'Filter the statute book' : 'Filter bills'}
                    search={{
                        value: typed, onChange: setTyped, placeholder: 'Title or summary', label: statute ? 'Search the statute book' : 'Search bills',
                        maxLength: GOV_LIST_SEARCH_MAX, invalid: typedProblem !== null, describedBy: problemId,
                    }}
                    quick={{
                        label: statute ? 'Filter by standing' : 'Filter by stage',
                        options: countedQuick(quickShown, counts),
                        value: filter.quick,
                        defaultValue: 'all',
                        onChange: (k) => setChosen((f) => ({ ...f, quick: k })),
                        tone: (k) => (k === 'voting' ? 'warn' : 'accent'),
                    }}
                    count={{ shown: null, noun, nounOne: statute ? 'act' : 'bill', order: 'newest first', narrowedOnly: true }}
                    onClearAll={clearAll}
                />
                {typedProblem && <p id={problemId} role="alert" className="text-[12px] text-risk" data-testid="legislation-search-problem">{typedProblem}</p>}
            </div>

            {pages.status === 'error' && rows.length === 0 && (
                <div className="rounded-xl border border-line bg-panel px-5 py-4" data-testid="legislation-unavailable">
                    <Unavailable what={statute ? 'the statute book' : 'the bills'} words={refusal} onRetry={refusal ? undefined : pages.retry} />
                </div>
            )}
            {pages.status === 'loading' && rows.length === 0 && (
                <BlockSkeleton rows={6} label={statute ? 'Loading the statute book' : 'Loading the bills'} className="rounded-xl border border-line bg-panel p-5" />
            )}
            {pages.status === 'ready' && rows.length === 0 && pages.page === 1 && (
                <p className="animate-rise flex items-center gap-3 rounded-xl border border-line bg-panel px-5 py-6 text-[14px] text-mute" data-testid="legislation-empty">
                    <i className={cx('fa-solid text-[16px] text-faint', statute ? 'fa-book' : 'fa-scroll')} aria-hidden="true" />
                    {filtered ? `No ${noun} match.` : statute ? 'No act has passed yet.' : 'No bills yet.'}
                </p>
            )}

            {(rows.length > 0 || pages.page > 1) && (
                <div className="flex min-w-0 flex-col">
                <section aria-labelledby={`${scope}-list-head`} className="overflow-hidden rounded-xl border border-line bg-panel" data-testid="legislation-panel">
                    <h2 id={`${scope}-list-head`} ref={headRef} tabIndex={-1} className="sr-only">{`${statute ? 'Statute book' : 'Bills'}, page ${pages.page}`}</h2>
                    <ul key={pages.page} aria-label={statute ? 'Acts' : 'Bills'} className="animate-rise" data-testid="legislation-list" data-page={pages.page}>
                        {rows.map((row, i) => (statute
                            ? <StatuteRowItem key={row.id} row={row as GovStatuteRow} index={i} date={date} onOpen={() => onViewLegislation({ id: row.id })} />
                            : <BillRowItem key={row.id} row={row as GovBillRow} index={i} nowMs={nowMs} onOpen={() => onViewLegislation({ id: row.id })} />))}
                    </ul>
                    {pages.status === 'error' && rows.length > 0 && (
                        <div className="border-t border-line-2 px-4 py-2 md:px-5" data-testid="legislation-older-unavailable">
                            <Unavailable what="the next page" words={refusal} onRetry={refusal ? undefined : pages.retry} />
                        </div>
                    )}
                </section>
                <Pager className="mt-3"
                    page={pages.page}
                    pages={null}
                    hasNext={pages.hasOlder}
                    busy={pages.status === 'loading'}
                    noun={noun}
                    nounOne={statute ? 'act' : 'bill'}
                    words="time"
                    onPage={(p) => (p > pages.page ? pages.older() : pages.newer())}
                    size={size}
                    onSize={setSize}
                    focusRef={headRef}
                    label={statute ? 'Statute book pages' : 'Bills pages'}
                />
                </div>
            )}

            {creating && (
                <BillEditor
                    offices={offices.filter((p) => p.canProposeLegislation === true)}
                    onClose={() => onCreateClose?.()}
                    onSaved={(id) => { onCreateClose?.(); refresh(); if (id) onViewLegislation({ id }); }}
                />
            )}
        </div>
    );
};

const ROW = 'sf-enter group relative flex flex-col gap-1.5 border-t border-line-2 px-4 py-3.5 transition-colors duration-150 first:border-t-0 hover:bg-panel-2 md:px-5';
const OPEN = 'text-left outline-hidden after:absolute after:inset-0 focus-visible:after:outline-solid focus-visible:after:outline-2 focus-visible:after:-outline-offset-2 focus-visible:after:outline-accent-line';
const stagger = (i: number) => ({ '--sf-stagger': `${Math.min(i, 10) * 22}ms` }) as React.CSSProperties;

function BillRowItem({ row, index, nowMs, onOpen }: { row: GovBillRow; index: number; nowMs: number; onOpen: () => void }) {
    const voting = row.status === 'Voting';
    const total = row.tally.for + row.tally.against + row.tally.abstain;
    return (
        <li className={cx(ROW, voting && 'before:absolute before:inset-y-0 before:left-0 before:w-[3px] before:bg-warn')} style={stagger(index)} data-testid="bill-row" data-status={row.status}>
            <div className="flex items-start justify-between gap-3">
                <h3 className="min-w-0 font-serif text-[15.5px] font-semibold leading-snug text-ink break-words">
                    {/* The title is the row's one control; its ::after stretches over the row so a click anywhere opens it. */}
                    <button type="button" onClick={onOpen} className={OPEN}>{row.title}</button>
                </h3>
                <BillStatusChip status={row.status} stalled={row.stalled} votingStart={row.votingStart} nowMs={nowMs} className="shrink-0 justify-end" />
            </div>
            {row.summary && <p className="line-clamp-2 max-w-3xl text-[13px] leading-[1.5] text-ink-2">{row.summary}</p>}
            <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[12.5px] text-mute">
                {row.author && <span>{`By ${row.author.name}`}</span>}
                {row.sponsorOffice && <span><i className="fa-solid fa-landmark mr-1.5 text-[10px]" aria-hidden="true" />{row.sponsorOffice.name}</span>}
                {row.isConstitutionalAmendment && <MonoLabel size="xs" tone="mute">Constitutional amendment</MonoLabel>}
                {voting && total > 0 && <span className="tabular-nums" data-testid="bill-tally">{`${row.tally.for} for · ${row.tally.against} against · ${row.tally.abstain} abstained`}</span>}
            </p>
        </li>
    );
}

function StatuteRowItem({ row, index, date, onOpen }: { row: GovStatuteRow; index: number; date: (iso: string | null) => string; onOpen: () => void }) {
    const repealed = row.status === 'Repealed';
    // A passed bill that repealed it is the reason, and it is named: no "No reason was recorded" beside it.
    const reason = repealed ? repealReasonWords(row.repealReason, !!row.repealedBy) : null;
    return (
        <li className={ROW} style={stagger(index)} data-testid="statute-row" data-status={row.status}>
            <div className="flex items-start justify-between gap-3">
                <h3 className="min-w-0 font-serif text-[15.5px] font-semibold leading-snug break-words">
                    {/* The strike sits on the button itself: an inline-block does not take its heading's decoration. */}
                    <button type="button" onClick={onOpen} className={cx(OPEN, repealed ? 'text-mute line-through decoration-1' : 'text-ink')} data-testid="statute-title">{row.title}</button>
                </h3>
                {/* The book's own standing: In force (a passed act) or Amended, or Repealed; one dot chip, as Bills and Motions. */}
                <StatusChip word={row.status === 'Passed' ? 'In force' : row.status} size="sm" dot className="shrink-0" />
            </div>
            {row.summary && <p className={cx('line-clamp-2 max-w-3xl text-[13px] leading-[1.5]', repealed ? 'text-mute' : 'text-ink-2')}>{row.summary}</p>}
            <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[12.5px] text-mute">
                {row.passedAt && <span>{`Passed ${date(row.passedAt)}`}</span>}
                {row.parentAction && <span>{row.parentAction === 'repeals' ? 'Repeals an earlier act' : 'Amends an earlier act'}</span>}
                {row.isConstitutionalAmendment && <MonoLabel size="xs" tone="mute">Constitutional amendment</MonoLabel>}
            </p>
            {repealed && (
                <p className="text-[12.5px] text-mute" data-testid="statute-repealed">
                    {`Repealed${row.repealedAt ? ` ${date(row.repealedAt)}` : ''}${row.repealedBy ? ` by ${row.repealedBy.title}` : ''}.`}
                    {reason && <span className={cx('ml-1.5', reason.recorded ? 'italic text-ink-2' : '')} data-testid="statute-repeal-reason">{reason.text}</span>}
                </p>
            )}
        </li>
    );
}

export default LegislationTab;
