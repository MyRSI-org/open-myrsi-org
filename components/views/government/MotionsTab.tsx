import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { useAuth, useFormatDate } from '../../../contexts/AuthContext';
import { useGovernment } from '../../../contexts/GovernmentContext';
import { useNow } from '../../../hooks/useNow';
import apiService from '../../../services/apiService';
import { FilterBar, MonoLabel, Pager, StatusChip, useCursorPages, usePageSize } from '../../shared/ui';
import { cx } from '../../shared/ui/surface/cx';
import type { GovMotionRow, GovStatusCounts } from '../../../lib/governmentReads';
import { GOVERNMENT_UPDATE_EVENT, type GovernmentUpdateDetail } from '../../../lib/governmentRealtime';
import {
    GOV_LIST_SEARCH_MAX, MOTION_QUICK, NO_LIST_FILTER, countedQuick, hasIdTitleStatus, idListQuery, instrumentsFor, isIdCursor, isListFiltered,
    landPage, landStatusCounts, liveOfficesOf, searchProblem, type ListFilter,
} from './shell/govList';
import { useHeldCounts } from './shell/useHeldCounts';
import MotionEditor from './motions/MotionEditor';
import { motionStatusWord } from './motions/motionModel';
import { BlockSkeleton, Unavailable } from './shell/states';

/**
 * The Motions page: the server's own list on the kit FilterBar (the search, the stage quick row) and ONE list panel ending
 * in the kit Pager. A secret motion's row carries no tally until it is decided. Each row opens the motion's record address.
 * The page's verb is the header's Raise a motion, for gov:manage or a member in a live seat that can propose (the server
 * decides again).
 */
interface MotionsTabProps {
    /** Opens a motion's record. */
    onViewMotion?: (motion: { id: number }) => void;
    /** Inside the module shell, whose header names the page and carries its verb. */
    embedded?: boolean;
    /** The shell's header asked to raise a motion; the dialog opens here. */
    createOpen?: boolean;
    onCreateClose?: () => void;
    /** Whether this viewer may raise a motion, so the shell draws the verb or leaves it out. */
    onCanCreate?: (can: boolean) => void;
}

const SEARCH_DELAY_MS = 300;
const statusOf = (err: unknown): number | null => {
    const s = (err as { status?: unknown } | null)?.status;
    return typeof s === 'number' ? s : null;
};

const MotionsTab: React.FC<MotionsTabProps> = ({ onViewMotion, embedded = false, createOpen = false, onCreateClose, onCanCreate }) => {
    const { currentUser, hasPermission } = useAuth();
    const { governmentPositions, governmentPositionHolders } = useGovernment();
    const fmt = useFormatDate();
    const nowMs = useNow(30_000).getTime();
    const headRef = useRef<HTMLHeadingElement>(null);
    const problemId = useId();

    const offices = useMemo(() => liveOfficesOf(currentUser?.id, governmentPositions, governmentPositionHolders, nowMs),
        [currentUser?.id, governmentPositions, governmentPositionHolders, nowMs]);
    const canRaise = instrumentsFor(offices, hasPermission('gov:manage')).motion;
    useEffect(() => { onCanCreate?.(canRaise); }, [onCanCreate, canRaise]);
    const creating = createOpen && canRaise;
    const canParticipate = hasPermission('gov:participate');

    const [filter, setFilter] = useState<ListFilter>(NO_LIST_FILTER);
    const [typed, setTyped] = useState('');
    const typedProblem = searchProblem(typed);
    useEffect(() => {
        if (typedProblem) return undefined;
        const t = setTimeout(() => setFilter((f) => (f.search === typed ? f : { ...f, search: typed })), SEARCH_DELAY_MS);
        return () => clearTimeout(t);
    }, [typed, typedProblem]);

    const [size, setSize] = usePageSize('gov-motions');
    // The quick row's exact counts ride the first page, counted under the search (never the pill chosen).
    const countsKey = filter.search.trim();
    const { counts, hold } = useHeldCounts<GovStatusCounts>(countsKey);
    const load = useCallback(async (cursor: number | null) => {
        const raw: unknown = await apiService.getStateSubset(idListQuery('gov_motions', MOTION_QUICK, filter, size, cursor)).catch((e: unknown) => {
            if (cursor === null) hold(countsKey, null);
            throw e;
        });
        const page = landPage<GovMotionRow, number>(raw, 'govMotions', hasIdTitleStatus as (r: unknown) => r is GovMotionRow, isIdCursor);
        if (cursor === null) hold(countsKey, page ? landStatusCounts(raw, 'govMotionsCounts') : null);
        if (!page) throw new Error('bad page');
        return { rows: page.rows, next: page.next };
    }, [filter, size, countsKey, hold]);
    const pages = useCursorPages<GovMotionRow, number>(load, `${JSON.stringify(filter)}|${size}`);
    const { refresh } = pages;

    useEffect(() => {
        const onUpdate = (ev: Event) => {
            const d = (ev as CustomEvent<GovernmentUpdateDetail>).detail ?? {};
            if (!d.kind || d.kind === 'motion' || d.kind === 'structure') refresh();
        };
        window.addEventListener(GOVERNMENT_UPDATE_EVENT, onUpdate);
        return () => window.removeEventListener(GOVERNMENT_UPDATE_EVENT, onUpdate);
    }, [refresh]);

    const rows = pages.rows;
    const filtered = isListFiltered(filter);
    const clearAll = () => { setTyped(''); setFilter(NO_LIST_FILTER); };
    const refusal = pages.status === 'error' && statusOf(pages.error) === 400 ? "These filters couldn't be used. Clear them to see every motion." : null;

    return (
        <div className="flex flex-col gap-4" data-testid="motions-page">
            {!embedded && <h2 className="text-[15px] font-semibold text-ink">Motions</h2>}
            <div className="flex flex-col gap-2">
                <FilterBar
                    label="Filter motions"
                    search={{ value: typed, onChange: setTyped, placeholder: 'Title', label: 'Search motions by title', maxLength: GOV_LIST_SEARCH_MAX, invalid: typedProblem !== null, describedBy: problemId }}
                    quick={{
                        label: 'Filter by stage',
                        options: countedQuick(MOTION_QUICK, counts),
                        value: filter.quick,
                        defaultValue: 'all',
                        onChange: (k) => setFilter((f) => ({ ...f, quick: k })),
                        tone: (k) => (k === 'voting' ? 'warn' : 'accent'),
                    }}
                    count={{ shown: null, noun: 'motions', nounOne: 'motion', order: 'newest first', narrowedOnly: true }}
                    onClearAll={clearAll}
                />
                {typedProblem && <p id={problemId} role="alert" className="text-[12px] text-risk" data-testid="motions-search-problem">{typedProblem}</p>}
            </div>

            {pages.status === 'error' && rows.length === 0 && (
                <div className="rounded-xl border border-line bg-panel px-5 py-4" data-testid="motions-unavailable">
                    <Unavailable what="the motions" words={refusal} onRetry={refusal ? undefined : pages.retry} />
                </div>
            )}
            {pages.status === 'loading' && rows.length === 0 && <BlockSkeleton rows={6} label="Loading the motions" className="rounded-xl border border-line bg-panel p-5" />}
            {pages.status === 'ready' && rows.length === 0 && pages.page === 1 && (
                <p className="animate-rise flex items-center gap-3 rounded-xl border border-line bg-panel px-5 py-6 text-[14px] text-mute" data-testid="motions-empty">
                    <i className="fa-solid fa-scale-balanced text-[16px] text-faint" aria-hidden="true" />
                    {filtered ? 'No motions match.' : 'No motions have been raised yet.'}
                </p>
            )}

            {(rows.length > 0 || pages.page > 1) && (
                <div className="flex min-w-0 flex-col">
                <section aria-labelledby="motions-list-head" className="overflow-hidden rounded-xl border border-line bg-panel" data-testid="motions-panel">
                    <h2 id="motions-list-head" ref={headRef} tabIndex={-1} className="sr-only">{`Motions, page ${pages.page}`}</h2>
                    <ul key={pages.page} aria-label="Motions" className="animate-rise" data-testid="motions-list" data-page={pages.page}>
                        {rows.map((row, i) => (
                            <MotionRowItem key={row.id} row={row} index={i} canVote={canParticipate && (row.restrictedToOfficeIds.length === 0 || row.restrictedToOfficeIds.some((id) => offices.some((o) => o.id === id)))} nowMs={nowMs} when={(iso) => fmt(iso)} onOpen={() => onViewMotion?.({ id: row.id })} />
                        ))}
                    </ul>
                    {pages.status === 'error' && rows.length > 0 && (
                        <div className="border-t border-line-2 px-4 py-2 md:px-5" data-testid="motions-older-unavailable">
                            <Unavailable what="the next page" words={refusal} onRetry={refusal ? undefined : pages.retry} />
                        </div>
                    )}
                </section>
                <Pager className="mt-3"
                    page={pages.page} pages={null} hasNext={pages.hasOlder} busy={pages.status === 'loading'} noun="motions" nounOne="motion" words="time"
                    onPage={(p) => (p > pages.page ? pages.older() : pages.newer())} size={size} onSize={setSize} focusRef={headRef} label="Motions pages"
                />
                </div>
            )}

            {creating && (
                <MotionEditor
                    onClose={() => onCreateClose?.()}
                    onSaved={(id) => { onCreateClose?.(); refresh(); if (id) onViewMotion?.({ id }); }}
                />
            )}
        </div>
    );
};

function MotionRowItem({ row, index, canVote, nowMs, when, onOpen }: {
    row: GovMotionRow; index: number; canVote: boolean; nowMs: number; when: (iso: string) => string; onOpen: () => void;
}) {
    const voting = row.status === 'Voting';
    const closed = voting && row.closesAt !== null && !(Date.parse(row.closesAt) > nowMs);
    const decided = row.status === 'Passed' || row.status === 'Failed';
    return (
        <li
            className={cx(
                'sf-enter group relative flex flex-col gap-1.5 border-t border-line-2 px-4 py-3.5 transition-colors duration-150 first:border-t-0 hover:bg-panel-2 md:px-5',
                voting && 'before:absolute before:inset-y-0 before:left-0 before:w-[3px] before:bg-warn',
            )}
            style={{ '--sf-stagger': `${Math.min(index, 10) * 22}ms` } as React.CSSProperties}
            data-testid="motion-row"
            data-status={row.status}
        >
            <div className="flex items-start justify-between gap-3">
                <h3 className="min-w-0 font-serif text-[15.5px] font-semibold leading-snug text-ink break-words">
                    <button type="button" onClick={onOpen} className="text-left outline-hidden after:absolute after:inset-0 focus-visible:after:outline-solid focus-visible:after:outline-2 focus-visible:after:-outline-offset-2 focus-visible:after:outline-accent-line">
                        {row.title}
                    </button>
                </h3>
                <StatusChip word={motionStatusWord(row.status)} size="sm" dot live={voting && !closed} className="shrink-0" />
            </div>
            <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[12.5px] text-mute">
                {row.createdBy && <span>{`Raised by ${row.createdBy.name}`}</span>}
                {row.isSecretBallot && <MonoLabel size="xs" tone="mute">Secret ballot</MonoLabel>}
                {row.restrictedToOfficeIds.length > 0 && <span><i className="fa-solid fa-lock mr-1.5 text-[10px]" aria-hidden="true" />{row.restrictedToOfficeIds.length === 1 ? 'One office votes' : `${row.restrictedToOfficeIds.length} offices vote`}</span>}
                {voting && row.closesAt && <span data-testid="motion-closes"><i className="fa-regular fa-clock mr-1.5" aria-hidden="true" />{closed ? 'Voting has closed' : `Closes ${when(row.closesAt)}`}</span>}
                {decided && row.tally && <span className="tabular-nums" data-testid="motion-row-tally">{`${row.tally.for} for · ${row.tally.against} against · ${row.tally.abstain} abstained`}</span>}
            </p>
            {voting && canVote && row.hasVoted !== undefined && (
                <p className={cx('text-[12px] font-medium', row.hasVoted ? 'text-ok' : 'text-warn')} data-testid="motion-row-voted">
                    <i className={cx('fa-solid mr-1.5', row.hasVoted ? 'fa-check' : 'fa-circle-exclamation')} aria-hidden="true" />
                    {row.hasVoted ? "You've voted" : "You haven't voted"}
                </p>
            )}
        </li>
    );
}

export default MotionsTab;
