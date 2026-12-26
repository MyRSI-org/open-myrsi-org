import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { useAuth, useFormatDate } from '../../../contexts/AuthContext';
import { useGovernment } from '../../../contexts/GovernmentContext';
import { useNow } from '../../../hooks/useNow';
import apiService from '../../../services/apiService';
import { ActionButton, FilterBar, MonoLabel, Pager, StatusChip, useCursorPages, usePageSize } from '../../shared/ui';
import { cx } from '../../shared/ui/surface/cx';
import { parseGovSearch, type GovElectionRow, type GovStatusCounts } from '../../../lib/governmentReads';
import { GOVERNMENT_UPDATE_EVENT, type GovernmentUpdateDetail } from '../../../lib/governmentRealtime';
import { FLAG_TITLE, nextStep, standingFlag, zonedTime } from './electionView';
import { METHOD_WORDS, rowAsElection } from './elections/electionRecordModel';
import {
    ELECTION_QUICK, ELECTION_SEARCH_MAX, NO_FILTER, electionsQuery, isFiltered, landElectionsPage, mayCallElection, officeOptionsOf, outcomeLine,
    type ElectionQuick, type ElectionsFilter,
} from './elections/electionsListModel';
import CallElectionDialog from './elections/CallElectionDialog';
import { BlockSkeleton, Unavailable } from './shell/states';
import { countedQuick, landStatusCounts } from './shell/govList';
import { useHeldCounts } from './shell/useHeldCounts';

/**
 * The Elections page: the server's own list, on the kit FilterBar (the search first, an Office facet, the stage quick
 * row) and ONE list panel with the kit Pager at its foot (Newer / Older over the server's cursor, 25 / 50 / 100), as
 * Hulls and the Ledger are. A failed read says so and offers to try again; "no elections" is said only when the read
 * succeeded. A new page rises in, its rows in turn. Each row opens the election's record address.
 *
 * The page's verb is the shell header's ONE act, Call an election, for an electoral officer or a member in a live seat that
 * can call one (never `user.role`); the dialog itself offers a by-election while an elected office has an empty seat.
 */
interface ElectionsTabProps {
    onViewElection: (election: { id: number }) => void;
    /** Inside the module shell, whose header names the page and carries its verb. */
    embedded?: boolean;
    /** The shell's header asked to call an election. */
    createOpen?: boolean;
    onCreateClose?: () => void;
    /** Whether this viewer may call an election, so the shell draws the verb or leaves it out. */
    onCanCreate?: (can: boolean) => void;
}

const SEARCH_DELAY_MS = 300;

const statusOf = (err: unknown): number | null => {
    const s = (err as { status?: unknown } | null)?.status;
    return typeof s === 'number' ? s : null;
};

const ElectionsTab: React.FC<ElectionsTabProps> = ({ onViewElection, embedded = false, createOpen = false, onCreateClose, onCanCreate }) => {
    const { hasPermission, currentUser } = useAuth();
    const nowMs = useNow().getTime();
    const { governmentPositions, governmentPositionHolders } = useGovernment();
    const fmt = useFormatDate();
    // The Pager hands the focus to the list's heading after a move (the shell's header names the page).
    const headRef = useRef<HTMLHeadingElement>(null);
    const problemId = useId();

    const canParticipate = hasPermission('gov:participate');
    const canCall = mayCallElection(currentUser?.id, hasPermission('gov:electoral_officer'), governmentPositions, governmentPositionHolders, nowMs);
    useEffect(() => { onCanCreate?.(canCall); }, [onCanCreate, canCall]);

    const [ownCreate, setOwnCreate] = useState(false);
    const creating = ownCreate || (createOpen && canCall);

    // The filter: the search reaches the query a moment after typing stops, and only when the server would take it.
    const [filter, setFilter] = useState<ElectionsFilter>(NO_FILTER);
    const [typed, setTyped] = useState('');
    const typedCheck = parseGovSearch(typed);
    const typedProblem = 'problem' in typedCheck ? typedCheck.problem : null;
    useEffect(() => {
        if (typedProblem) return undefined;
        const t = setTimeout(() => setFilter((f) => (f.search === typed ? f : { ...f, search: typed })), SEARCH_DELAY_MS);
        return () => clearTimeout(t);
    }, [typed, typedProblem]);

    const [size, setSize] = usePageSize('gov-elections');
    // Offices the rows named that the bundle no longer lists (an abolished one) stay filterable once a page named them.
    const [seenOffices, setSeenOffices] = useState<ReadonlyMap<number, { name: string; abolished: boolean }>>(() => new Map());
    // The stage row's exact counts ride the first page, counted under the search and the office (never the stage chosen).
    const countsKey = `${filter.search.trim()}|${filter.officeId ?? ''}`;
    const { counts, hold } = useHeldCounts<GovStatusCounts>(countsKey);
    const load = useCallback(async (cursor: number | null) => {
        const raw: unknown = await apiService.getStateSubset(electionsQuery(filter, size, cursor)).catch((e: unknown) => {
            if (cursor === null) hold(countsKey, null);
            throw e;
        });
        const page = landElectionsPage(raw);
        if (cursor === null) hold(countsKey, page ? landStatusCounts(raw, 'govElectionsCounts') : null);
        if (!page) throw new Error('bad page');
        const named = page.rows.flatMap((r) => (r.office ? [r.office] : []));
        if (named.length > 0) {
            setSeenOffices((m) => {
                if (named.every((o) => m.has(o.id))) return m;
                const next = new Map(m);
                for (const o of named) if (!next.has(o.id)) next.set(o.id, { name: o.name, abolished: o.abolished });
                return next;
            });
        }
        return { rows: page.rows, next: page.next };
    }, [filter, size, countsKey, hold]);
    const pages = useCursorPages<GovElectionRow, number>(load, `${JSON.stringify(filter)}|${size}`);
    const { refresh } = pages;

    // A change to an election (its record or its list) re-reads page 1 in place; a later page holds still.
    useEffect(() => {
        const onUpdate = (ev: Event) => {
            const d = (ev as CustomEvent<GovernmentUpdateDetail>).detail ?? {};
            if (!d.kind || d.kind === 'election' || d.kind === 'structure') refresh();
        };
        window.addEventListener(GOVERNMENT_UPDATE_EVENT, onUpdate);
        return () => window.removeEventListener(GOVERNMENT_UPDATE_EVENT, onUpdate);
    }, [refresh]);

    const rows = pages.rows;
    const officeOptions = useMemo(() => officeOptionsOf(governmentPositions, seenOffices), [governmentPositions, seenOffices]);

    const filtered = isFiltered(filter);
    const clearAll = () => { setTyped(''); setFilter(NO_FILTER); };
    // The server refused the filter itself (a 400): trying again would be refused again, so it says so and the bar's Clear
    // all is the way back. Anything else is a read that failed, with Try again. (The search is checked before it is sent.)
    const refusal = pages.status === 'error' && statusOf(pages.error) === 400 ? "These filters couldn't be used. Clear them to see every election." : null;

    return (
        <div className="flex flex-col gap-4" data-testid="elections-page">
            {!embedded && (
                <div className="flex items-center justify-between">
                    <h2 className="text-[15px] font-semibold text-ink">Elections</h2>
                    {canCall && <ActionButton size="sm" onClick={() => setOwnCreate(true)}>Call an election</ActionButton>}
                </div>
            )}

            <div className="flex flex-col gap-2">
                <FilterBar
                    label="Filter elections"
                    search={{
                        value: typed, onChange: setTyped, placeholder: 'Title', label: 'Search elections by title', maxLength: ELECTION_SEARCH_MAX,
                        invalid: typedProblem !== null, describedBy: problemId,
                    }}
                    facets={officeOptions.length > 0 ? [{
                        key: 'office', name: 'Office', icon: 'fa-landmark', value: filter.officeId, options: officeOptions,
                        onChange: (v: string | number | null) => setFilter((f) => ({ ...f, officeId: typeof v === 'number' ? v : null })),
                    }] : []}
                    quick={{
                        label: 'Filter by stage',
                        options: countedQuick(ELECTION_QUICK, counts),
                        value: filter.quick,
                        defaultValue: 'all',
                        onChange: (k) => setFilter((f) => ({ ...f, quick: k as ElectionQuick })),
                        tone: (k) => (k === 'voting' ? 'warn' : 'accent'),
                    }}
                    count={{ shown: null, noun: 'elections', nounOne: 'election', order: 'newest first', narrowedOnly: true }}
                    onClearAll={clearAll}
                />
                {typedProblem && (
                    <p id={problemId} role="alert" className="text-[12px] text-risk" data-testid="elections-search-problem">{typedProblem}</p>
                )}
            </div>

            {pages.status === 'error' && rows.length === 0 && (
                <div className="rounded-xl border border-line bg-panel px-5 py-4" data-testid="elections-unavailable">
                    <Unavailable what="the elections" words={refusal} onRetry={refusal ? undefined : pages.retry} />
                </div>
            )}
            {pages.status === 'loading' && rows.length === 0 && (
                <BlockSkeleton rows={6} label="Loading the elections" className="rounded-xl border border-line bg-panel p-5" />
            )}
            {pages.status === 'ready' && rows.length === 0 && pages.page === 1 && (
                <p className="animate-rise flex items-center gap-3 rounded-xl border border-line bg-panel px-5 py-6 text-[14px] text-mute" data-testid="elections-empty">
                    <i className="fa-solid fa-check-to-slot text-[16px] text-faint" aria-hidden="true" />
                    {filtered ? 'No elections match.' : 'No elections have been called yet.'}
                </p>
            )}

            {(rows.length > 0 || pages.page > 1) && (
                <div className="flex min-w-0 flex-col">
                <section aria-labelledby="elections-list-head" className="overflow-hidden rounded-xl border border-line bg-panel" data-testid="elections-panel">
                    <h2 id="elections-list-head" ref={headRef} tabIndex={-1} className="sr-only">{`Elections, page ${pages.page}`}</h2>
                    {/* A new page rises in (keyed on the page; folded under reduced motion), its rows in turn. */}
                    <ul key={pages.page} aria-label="Elections" className="animate-rise" data-testid="elections-list" data-page={pages.page}>
                        {rows.map((row, i) => (
                            <ElectionRow
                                key={row.id}
                                row={row}
                                index={i}
                                canParticipate={canParticipate}
                                when={(iso) => zonedTime(iso, fmt.prefs)}
                                onOpen={() => onViewElection({ id: row.id })}
                            />
                        ))}
                    </ul>
                    {pages.status === 'error' && rows.length > 0 && (
                        <div className="border-t border-line-2 px-4 py-2 md:px-5" data-testid="elections-older-unavailable">
                            <Unavailable what="the next page" words={refusal} onRetry={refusal ? undefined : pages.retry} />
                        </div>
                    )}
                </section>
                <Pager className="mt-3"
                    page={pages.page}
                    pages={null}
                    hasNext={pages.hasOlder}
                    busy={pages.status === 'loading'}
                    noun="elections"
                    nounOne="election"
                    words="time"
                    onPage={(p) => (p > pages.page ? pages.older() : pages.newer())}
                    size={size}
                    onSize={setSize}
                    focusRef={headRef}
                    label="Elections pages"
                />
                </div>
            )}

            {creating && <CallElectionDialog onClose={() => { setOwnCreate(false); onCreateClose?.(); }} onCalled={refresh} />}
        </div>
    );
};

function ElectionRow({ row, index, canParticipate, when, onOpen }: {
    row: GovElectionRow;
    index: number;
    canParticipate: boolean;
    when: (iso: string) => string;
    onOpen: () => void;
}) {
    const legacy = rowAsElection(row);
    const flagged = standingFlag(legacy) !== null;
    const next = flagged ? null : nextStep(legacy);
    const voting = row.status === 'Voting';
    const outcome = !next && !flagged && !voting ? outcomeLine(row) : null;
    const named = (row.status === 'Concluded' || row.status === 'Counted') && (row.winners?.length ?? 0) > 0;
    return (
        <li
            className={cx(
                'sf-enter group relative flex flex-col gap-1.5 border-t border-line-2 px-4 py-3.5 transition-colors duration-150 first:border-t-0 hover:bg-panel-2 md:px-5',
                // An open poll wears the module's one warn edge (Voting is warn on the chip too).
                voting && 'before:absolute before:inset-y-0 before:left-0 before:w-[3px] before:bg-warn',
            )}
            style={{ '--sf-stagger': `${Math.min(index, 10) * 22}ms` } as React.CSSProperties}
            data-testid="election-row"
            data-status={row.status}
        >
            <div className="flex items-start justify-between gap-3">
                <h3 className="min-w-0 text-[14.5px] font-semibold text-ink break-words">
                    {/* The title is the row's one control; its ::after stretches over the row so a click anywhere opens it. */}
                    <button type="button" onClick={onOpen} className="text-left outline-hidden after:absolute after:inset-0 focus-visible:after:outline-solid focus-visible:after:outline-2 focus-visible:after:-outline-offset-2 focus-visible:after:outline-accent-line">
                        {row.title}
                    </button>
                </h3>
                <StatusChip word={row.status} size="sm" dot className="shrink-0" />
            </div>
            <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[12.5px] text-mute">
                {row.office && <span><i className="fa-solid fa-landmark mr-1.5 text-[10px]" aria-hidden="true" />{row.office.name}{row.office.abolished ? ' (abolished)' : ''}</span>}
                <span>{METHOD_WORDS[row.electionType] ?? row.electionType}</span>
                {row.isByElection && <MonoLabel size="xs" tone="mute">By-election</MonoLabel>}
                {row.parentElectionId !== null && <MonoLabel size="xs" tone="mute">Runoff</MonoLabel>}
            </p>
            {flagged && (
                <p className="text-[12px] font-medium text-warn"><i className="fa-solid fa-triangle-exclamation mr-1.5" aria-hidden="true" />{FLAG_TITLE}</p>
            )}
            {next && <p className="text-[12px] text-mute"><i className="fa-regular fa-clock mr-1.5" aria-hidden="true" />{`${next.label} ${when(next.at)}`}</p>}
            {outcome && (
                <p className={cx('text-[12.5px]', named ? 'font-medium text-ink-2' : 'text-mute')} data-testid="election-outcome">
                    {named && <i className="fa-solid fa-award mr-1.5 text-[11px] text-ok" aria-hidden="true" />}
                    {outcome}
                </p>
            )}
            {voting && canParticipate && row.hasVoted !== undefined && (
                <p className={cx('text-[12px] font-medium', row.hasVoted ? 'text-ok' : 'text-warn')} data-testid="election-my-vote">
                    <i className={cx('fa-solid mr-1.5', row.hasVoted ? 'fa-check' : 'fa-circle-exclamation')} aria-hidden="true" />
                    {row.hasVoted ? "You've voted" : "You haven't voted yet"}
                </p>
            )}
        </li>
    );
}

export default ElectionsTab;
