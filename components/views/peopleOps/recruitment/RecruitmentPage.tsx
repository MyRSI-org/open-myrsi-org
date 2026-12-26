import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
    ActionButton, AgeStain, Chip, FilterBar, MemberChip, MemberPeek, MonoLabel, Pager, Popover, RowTable, Segmented, StageBoard, useCursorPages, usePageSize,
    type BarFacet, type Column, type StageCardDef, type StageDef, type StageOutcome,
} from '../../../shared/ui';
import { cx } from '../../../shared/ui/surface/cx';
import { MENU_ITEM } from '../../../shared/ui/surface/ModuleHeader';
import { Skeleton, SkeletonRows } from '../../../shared/ui/surface/Skeleton';
import { SKELETON_DELAY_MS } from '../../../shared/ui/surface/useShownAfter';
import type { CaseSource } from '../../../../lib/peopleOps';
import {
    codeOf, wordsOf, type InterviewEntry, type InterviewsRead, type PipelineStageView, type RecruitmentFilter, type RecruitmentRead,
    type RecruitmentRowView,
} from '../peopleOpsClient';
import { ReadFailed } from '../ReadFailed';
import { ageWords } from '../peopleOpsWords';
import type { Fact } from '../shell/peopleOpsShellModel';
import {
    FACET_SOURCES, SOURCE_WORDS, STATE_OPTIONS, atFinalStage, columnAlert, interviewLine, isDecided, isInternalCard, isOnHold,
    liftedBanWords, listCaption, listEmptyWords, listOnly, matchWords, nextStageOf, outcomeLabel, recruitmentFacts, stageDays,
    stageTone, stateOf,
} from './recruitmentModel';
import { AcceptDialog, DeclineDialog, type HeldPosition } from './RecruitmentDialogs';
import type { PlacementLists } from './decideModel';
import type { CaseDecideFacts } from '../../../../lib/hireFollowUps';

/**
 * The org's stages as the kit StageBoard's columns; a card carries its source, its match, its interview line and its age, and
 * moving it is the action: a drag, the kit's "Move to" menu, or the card's own "Move to next stage", each ONE `hr:move_stage`
 * with the stage the decider saw as its compare-and-set base. A move the server refuses as stale says so in its words, with
 * Reload. On hold is an outcome counted in the footer, never a column. Board / List is the view control (List is a RowTable
 * over the server cursor with the kit Pager); search, Opening, Source and State are the kit FilterBar, all run by the server.
 * The board draws the open applications only, so On hold and Decided are read on the List; the List's Any is every
 * application, a decided one saying its outcome where the stage is drawn, with no verb. Every verb is hidden without
 * `hr:recruiter` and the row's write access; Decline and Accept open their dialogs, which say what follows first.
 */

type Act = (action: string, payload: Record<string, unknown>) => Promise<unknown>;

export interface RecruitmentPageProps {
    load: (f: RecruitmentFilter, limit: number, before: string | null) => Promise<RecruitmentRead>;
    /** The interviews the viewer may read (the cards' interview lines); absent, no line is drawn. */
    loadInterviews?: () => Promise<InterviewsRead>;
    act: Act;
    now: number;
    timeZone?: string;
    /** The viewer's resolved permissions. */
    can: (permission: string) => boolean;
    /** The org's open vacancies (the Opening facet). */
    openings: ReadonlyArray<{ id: string; title: string }>;
    /** The positions a member holds (the Accept dialog's backfill question). */
    positionsOf: (userId: number) => readonly HeldPosition[];
    memberCount: number | null | undefined;
    memberLimit: number | null | undefined;
    /** The org's decline cooldown in days, null when it is not this viewer's to read. */
    cooldownDays: number | null;
    onOpen: (caseId: string) => void;
    /** Post a vacancy (the backfill's route, hr:manager); absent, hidden. */
    onAdvertise?: () => void;
    /** The org's units, ranks and clearance levels: the Accept dialog's placement (each part for its permission only). */
    placementLists?: PlacementLists;
    /** The Accept dialog's Decide facts (people_case's `decide`): the org's onboarding and the sponsor. */
    loadDecide?: (caseId: string) => Promise<CaseDecideFacts | null>;
    /** Opens the org's onboarding settings (hr:admin); absent, hidden. */
    onChangeOnboarding?: () => void;
    onToast: (words: string, tone: 'success' | 'error') => void;
    /** A change bumps this: the board and the list's first page are read again. */
    refreshSignal?: number;
    /** The header's facts, from the unfiltered board. */
    onFacts?: (facts: Fact[]) => void;
}

const ALL: RecruitmentFilter = { view: 'board', q: '', vacancyId: null, source: null, state: null };
const RECRUITER = 'hr:recruiter';

interface Notice { words: string; stale: boolean }

/** The first read of the board: a column a stage (four while the stages are unknown), each a head bar over card-shaped bars. One status says it. */
function BoardSkeleton({ columns }: { columns: number }) {
    return (
        <div role="status" aria-label="Reading the board" aria-busy="true" data-board-skeleton="" className="flex gap-3 overflow-hidden py-2">
            {Array.from({ length: Math.max(columns, 1) }, (_, c) => (
                <div key={c} aria-hidden="true" className="flex w-64 shrink-0 flex-col gap-2">
                    <Skeleton delay={SKELETON_DELAY_MS} className="h-4 w-1/2" sweepDelay={c * 150} />
                    {Array.from({ length: 2 + (c % 2) }, (__, i) => <Skeleton key={i} delay={SKELETON_DELAY_MS} className="h-20 w-full rounded-xl" sweepDelay={c * 150 + i * 100} />)}
                </div>
            ))}
        </div>
    );
}

/** The list's first read: rows of bars under one status. */
function ListSkeleton() {
    return (
        <div role="status" aria-label="Reading the applicants" aria-busy="true" data-list-skeleton="" className="py-4">
            <SkeletonRows rows={6} bar="h-9" delay={SKELETON_DELAY_MS} />
        </div>
    );
}

/**
 * The card's own verbs, each hidden without the right to use it. On the board (`menu`) a card carries one verb, the
 * keyboard twin or Accept, and Decline and Hold sit in its "More" menu (1f: moving the card is the action); the List's
 * row keeps them all as words.
 */
function CardVerbs({ row, next, final, menu = false, onMove, onAccept, onDecline, onHold, onResume }: {
    row: RecruitmentRowView;
    next: PipelineStageView | null;
    final: boolean;
    menu?: boolean;
    onMove: (to: PipelineStageView) => void;
    onAccept: () => void;
    onDecline: () => void;
    onHold: () => void;
    onResume: () => void;
}) {
    const [open, setOpen] = useState(false);
    const stop = (fn: () => void) => (e: React.MouseEvent) => { e.stopPropagation(); fn(); };
    const held = isOnHold(row);
    const name = row.subject.name || 'them';
    return (
        <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1" data-card-verbs="">
            {held ? (
                <ActionButton variant="link" size="sm" className="max-md:min-h-11" onClick={stop(onResume)} data-verb="resume">Resume</ActionButton>
            ) : final ? (
                <ActionButton variant="link" size="sm" className="max-md:min-h-11" onClick={stop(onAccept)} data-verb="accept">Accept</ActionButton>
            ) : next ? (
                <ActionButton variant="link" size="sm" className="max-md:min-h-11" onClick={stop(() => onMove(next))} aria-label={`Move ${name} to next stage, ${next.name}`} data-verb="next">Move to next stage</ActionButton>
            ) : null}
            {menu && !held ? (
                <Popover
                    role="menu"
                    label={`More for ${name}`}
                    placement="bottom-end"
                    open={open}
                    onOpenChange={setOpen}
                    trigger={(t) => (
                        <button
                            type="button"
                            {...t}
                            aria-label={`More for ${name}`}
                            data-card-more=""
                            className="ml-auto inline-flex size-8 shrink-0 items-center justify-center rounded-md text-dim hover:bg-ghost hover:text-ink max-md:size-11 outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-accent-line"
                        >
                            <i className="fa-solid fa-ellipsis text-[12px]" aria-hidden="true" />
                        </button>
                    )}
                >
                    <button type="button" role="menuitem" className={cx(MENU_ITEM, 'text-risk hover:text-risk')} data-verb="decline" onClick={() => { setOpen(false); onDecline(); }}>Decline</button>
                    <button type="button" role="menuitem" className={MENU_ITEM} data-verb="hold" onClick={() => { setOpen(false); onHold(); }}>Hold</button>
                </Popover>
            ) : (
                <>
                    <ActionButton variant="link" size="sm" className="max-md:min-h-11 text-risk" onClick={stop(onDecline)} data-verb="decline">Decline</ActionButton>
                    {!held && <ActionButton variant="link" size="sm" className="max-md:min-h-11 text-mute" onClick={stop(onHold)} data-verb="hold">Hold</ActionButton>}
                </>
            )}
        </span>
    );
}

export default function RecruitmentPage(p: RecruitmentPageProps) {
    const { load, loadInterviews, act, now, timeZone, can, openings, positionsOf, onOpen, onToast, refreshSignal = 0 } = p;
    const [filter, setFilter] = useState<RecruitmentFilter>(ALL);
    const [query, setQuery] = useState('');
    const [notice, setNotice] = useState<Notice | null>(null);
    const [declining, setDeclining] = useState<RecruitmentRowView | null>(null);
    const [accepting, setAccepting] = useState<RecruitmentRowView | null>(null);
    const headRef = useRef<HTMLHeadingElement>(null);
    const recruiter = can(RECRUITER);
    // A decided application takes no verb: it is drawn on the List for its outcome and its file, never moved again.
    const mayAct = useCallback((row: RecruitmentRowView) => recruiter && row.canWrite && row.level === 'full' && !isDecided(row), [recruiter]);
    const narrowed = filter.q !== '' || filter.vacancyId !== null || filter.source !== null;
    // The board reads the open applications whatever the State facet says (it never holds On hold or Decided: those open the List).
    const boardUnfiltered = !narrowed && !listOnly(filter.state);

    // The search runs on the server: a pause in typing applies it.
    useEffect(() => {
        const t = setTimeout(() => setFilter((f) => (f.q === query ? f : { ...f, q: query })), 300);
        return () => clearTimeout(t);
    }, [query]);

    // ── The board: one read of the server's board page (oldest first, its ceiling), with the org's stages. ──
    const [board, setBoard] = useState<{ status: 'loading' | 'ready' | 'error'; read: RecruitmentRead | null }>({ status: 'loading', read: null });
    const factsRef = useRef(p.onFacts);
    useEffect(() => { factsRef.current = p.onFacts; });
    const { q, vacancyId, source, state } = filter;
    const boardKey = `${q}|${vacancyId ?? ''}|${source ?? ''}|${state ?? ''}`;
    const [stages, setStages] = useState<PipelineStageView[]>([]);
    const genRef = useRef(0);
    const readBoard = useCallback(() => {
        const mine = ++genRef.current;
        load({ view: 'board', q, vacancyId, source, state }, 25, null).then(
            (read) => {
                if (genRef.current !== mine) return;
                setBoard({ status: 'ready', read });
                setStages(read.stages);
                if (q === '' && vacancyId === null && source === null && !listOnly(state)) factsRef.current?.(recruitmentFacts(read.rows, read.next !== null, now));
            },
            () => { if (genRef.current === mine) setBoard((b) => ({ status: 'error', read: b.read })); },
        );
    }, [load, q, vacancyId, source, state, now]);
    useEffect(() => { if (filter.view === 'board') readBoard(); }, [readBoard, filter.view]);

    // ── The list: the server's cursor, newest first, the kit Pager. ──
    const [size, setSize] = usePageSize('people-recruitment');
    const listing = filter.view === 'list';
    const readList = useCallback(async (cursor: string | null) => {
        // Nothing is read for the list while the board is shown.
        if (!listing) return { rows: [] as RecruitmentRowView[], next: null };
        const read = await load({ view: 'list', q, vacancyId, source, state }, size, cursor);
        setStages(read.stages);
        return { rows: read.rows, next: read.next, unsure: read.unsure };
    }, [load, listing, q, vacancyId, source, state, size]);
    const list = useCursorPages<RecruitmentRowView, string>(readList, listing ? `${boardKey}|${size}` : 'idle');
    const { refresh: refreshList } = list;

    // ── The interviews read once a mount (and on a change): each card's interview line. ──
    const [interviews, setInterviews] = useState<InterviewEntry[]>([]);
    useEffect(() => {
        if (!loadInterviews) return undefined;
        let live = true;
        loadInterviews().then((r) => { if (live) setInterviews(r.rows); }, () => { if (live) setInterviews([]); });
        return () => { live = false; };
    }, [loadInterviews, refreshSignal]);

    const reread = useCallback(() => {
        if (filter.view === 'board') readBoard();
        else refreshList();
    }, [filter.view, readBoard, refreshList]);
    const seenRef = useRef(refreshSignal);
    useEffect(() => {
        if (seenRef.current === refreshSignal) return;
        seenRef.current = refreshSignal;
        reread();
    }, [refreshSignal, reread]);

    const stageName = useCallback((id: string | null) => stages.find((s) => s.id === id)?.name ?? 'Not staged', [stages]);
    /** Where a List row stands in words: its stage, On hold, or a decided one's outcome. */
    const standing = (r: RecruitmentRowView): string => (isOnHold(r) ? 'On hold' : isDecided(r) ? outcomeLabel(r.outcome as string).words : stageName(r.stageId));

    // ── One write each. A stale base is said in the server's words, with Reload. ──
    const failed = useCallback((err: unknown, fallback: string) => {
        const stale = codeOf(err) === 'CASE_CHANGED';
        setNotice({ words: wordsOf(err, fallback), stale });
    }, []);
    const move = useCallback(async (row: RecruitmentRowView, toStageId: string) => {
        if (!mayAct(row) || row.stageId === toStageId) return;
        setNotice(null);
        // The card moves at once (the board's view transition); a refusal puts it back and says why.
        setBoard((b) => (b.read ? { ...b, read: { ...b.read, rows: b.read.rows.map((r) => (r.id === row.id ? { ...r, stageId: toStageId } : r)) } } : b));
        try {
            await act('hr:move_stage', { caseId: row.id, toStageId, baseStageId: row.stageId });
            reread();
        } catch (err) {
            setBoard((b) => (b.read ? { ...b, read: { ...b.read, rows: b.read.rows.map((r) => (r.id === row.id ? { ...r, stageId: row.stageId } : r)) } } : b));
            failed(err, "That card didn't move. Try again.");
        }
    }, [act, mayAct, reread, failed]);
    const simple = useCallback(async (action: 'hr:hold' | 'hr:resume', row: RecruitmentRowView, done: string) => {
        setNotice(null);
        try {
            await act(action, { caseId: row.id });
            onToast(done, 'success');
            reread();
        } catch (err) {
            failed(err, "That wasn't done. Try again.");
        }
    }, [act, onToast, reread, failed]);

    const verbsFor = (row: RecruitmentRowView, menu = false) => (mayAct(row) ? (
        <CardVerbs
            row={row}
            next={nextStageOf(stages, row)}
            final={atFinalStage(stages, row)}
            menu={menu}
            onMove={(to) => { void move(row, to.id); }}
            onAccept={() => setAccepting(row)}
            onDecline={() => setDeclining(row)}
            onHold={() => { void simple('hr:hold', row, 'On hold.'); }}
            onResume={() => { void simple('hr:resume', row, 'Resumed.'); }}
        />
    ) : null);

    const nameOf = (row: RecruitmentRowView) => row.subject.name || row.subject.handle || 'Unnamed applicant';
    const lines = (row: RecruitmentRowView) => {
        const source = row.card?.source ? SOURCE_WORDS[row.card.source as CaseSource] : null;
        const iv = interviewLine(row.id, interviews, now, timeZone);
        const ban = row.card?.priorBan ? liftedBanWords(row.card.priorBan, can('admin:user:ban')) : null;
        return (
            <span className="flex min-w-0 flex-col gap-1.5">
                {source && <MonoLabel size="xs" tone="dim" data-card-source="">{source}</MonoLabel>}
                {ban && <span className="text-[12px] text-warn" data-card-ban="">{ban}</span>}
                {iv && <span className="rounded-[6px] bg-info/10 px-2 py-1 text-[11.5px] text-info" data-card-interview="">{iv}</span>}
                {verbsFor(row, true)}
            </span>
        );
    };

    // ── The board's columns and cards. ──
    const boardRows = useMemo(() => board.read?.rows ?? [], [board.read]);
    const stageDefs: StageDef[] = stages.map((s) => ({ key: s.id, label: s.name, tone: stageTone(s.stageType), alert: columnAlert(s, boardRows, now) }));
    const cards: StageCardDef[] = boardRows.filter((r) => !isOnHold(r) && r.stageId !== null).map((r) => {
        const m = matchWords(r);
        return {
            id: r.id,
            stage: r.stageId as string,
            name: nameOf(r),
            // 1f's square tile: the name's first letter (an applicant may have no account, so no picture to draw).
            avatar: <span className="font-semibold uppercase text-ink-2">{nameOf(r).trim().charAt(0) || '?'}</span>,
            title: (
                <button type="button" className="min-w-0 truncate text-left hover:underline focus-visible:underline" onClick={() => onOpen(r.id)} data-card-open="">{nameOf(r)}</button>
            ),
            sub: r.subject.handle ? `@${r.subject.handle}` : undefined,
            flag: m ? <Chip tone={m.met ? 'ok' : 'warn'} size="sm" className="tabular-nums" data-card-match="">{m.text}</Chip> : undefined,
            body: lines(r),
            ageDays: stageDays(r, now),
            movable: mayAct(r),
        };
    });
    const whole = board.read !== null && board.read.next === null;
    const held = boardRows.filter(isOnHold).length;
    // The ON HOLD outcome opens the held applicants: the List, filtered to held.
    const outcomes: StageOutcome[] = whole && held > 0 ? [{
        key: 'on_hold', label: 'On hold', count: held, tone: 'neutral',
        onSelect: () => setFilter((f) => ({ ...f, view: 'list', state: 'held' })),
    }] : [];
    const onMove = recruiter ? (cardId: string, to: string) => {
        const row = boardRows.find((r) => r.id === cardId);
        if (row) void move(row, to);
    } : undefined;

    // ── The list's columns. ──
    const columns: Column<RecruitmentRowView>[] = [
        {
            key: 'applicant', header: 'Applicant', width: 'minmax(0,2fr)', phone: true,
            render: (r) => (
                <span className="flex min-w-0 flex-col">
                    {/* A member on the roster who applied carries the chip's link and card (a Client applicant is the name alone). */}
                    <MemberPeek userId={r.subject.userId} now={now} className="self-start"><span className="truncate font-semibold text-ink">{nameOf(r)}</span></MemberPeek>
                    {/* Below md the Stage column is hidden, so the sub-line carries the stage before the handle. */}
                    <span className="truncate text-[11.5px] text-mute" data-applicant-sub="">
                        {r.subject.handle ? (
                            <>
                                <span className="md:hidden">{`${standing(r)} · `}</span>
                                {`@${r.subject.handle}`}
                            </>
                        ) : standing(r)}
                    </span>
                </span>
            ),
        },
        {
            key: 'stage', header: 'Stage', width: 'minmax(0,1fr)', hideBelow: 'md',
            render: (r) => {
                if (isOnHold(r)) return <MonoLabel size="xs" tone="mute">On hold</MonoLabel>;
                if (isDecided(r)) {
                    const o = outcomeLabel(r.outcome as string);
                    return <MonoLabel size="xs" tone={o.tone} data-row-outcome={r.outcome}>{o.words}</MonoLabel>;
                }
                return <span className="text-ink-2">{stageName(r.stageId)}</span>;
            },
        },
        { key: 'source', header: 'Source', width: '112px', hideBelow: 'lg', render: (r) => <span className="text-ink-2">{r.card?.source ? SOURCE_WORDS[r.card.source] : ''}</span> },
        {
            key: 'owner', header: 'Recruiter', width: 'minmax(0,1fr)', hideBelow: 'lg',
            // A decided application owes no claim: one never claimed is left blank, as its Waiting cell is.
            render: (r) => (r.ownerId !== null
                ? <MemberChip userId={r.ownerId} density="inline" shift={null} />
                : isDecided(r) ? null : <span className="font-medium text-warn">Unclaimed</span>),
        },
        { key: 'match', header: 'Match', width: '72px', hideBelow: 'lg', render: (r) => { const m = matchWords(r); return m ? <Chip tone={m.met ? 'ok' : 'warn'} size="sm">{m.text}</Chip> : null; } },
        {
            key: 'age', header: 'Waiting', width: '96px', align: 'end', phone: true,
            render: (r) => {
                // A decided application waits on nothing.
                if (isDecided(r)) return null;
                const d = stageDays(r, now);
                return (
                    <span className="inline-flex flex-col items-end gap-1">
                        <span className="font-mono text-[11.5px] tabular-nums text-ink-2">{ageWords(d)}</span>
                        <AgeStain days={d} className="w-14" />
                    </span>
                );
            },
        },
        ...(recruiter ? [{ key: 'verbs', header: <span className="sr-only">Actions</span>, width: 'minmax(0,1.6fr)', hideBelow: 'md' as const, render: (r: RecruitmentRowView) => verbsFor(r) }] : []),
    ];

    const facets: BarFacet[] = [
        ...(openings.length > 0 ? [{
            key: 'opening', name: 'Opening', icon: 'fa-briefcase', value: filter.vacancyId,
            options: openings.map((o) => ({ value: o.id, label: o.title })),
            onChange: (v: string | number | null) => setFilter((f) => ({ ...f, vacancyId: typeof v === 'string' ? v : null })),
        }] : []),
        {
            key: 'source', name: 'Source', icon: 'fa-door-open', value: filter.source,
            options: FACET_SOURCES.map((s) => ({ value: s, label: SOURCE_WORDS[s] })),
            onChange: (v: string | number | null) => setFilter((f) => ({ ...f, source: typeof v === 'string' ? v as CaseSource : null })),
        },
        {
            key: 'state', name: 'State', icon: 'fa-flag', value: filter.state,
            options: STATE_OPTIONS.map((o) => ({ value: o.value, label: o.label })),
            // The board draws the open applications alone: On hold or Decided chosen there opens the List with it.
            onChange: (v: string | number | null) => setFilter((f) => {
                const next = stateOf(v);
                return { ...f, state: next, view: listOnly(next) ? 'list' : f.view };
            }),
        },
    ];

    const applicant = (row: RecruitmentRowView | null) => (row ? { caseId: row.id, name: nameOf(row), stageId: row.stageId } : null);
    const afterDecision = (words: string) => { onToast(words, 'success'); reread(); };

    return (
        <section aria-labelledby="recruitment-head" className="flex min-w-0 flex-col gap-4" data-recruitment="">
            <h2 id="recruitment-head" ref={headRef} tabIndex={-1} className="sr-only">Recruitment</h2>
            <FilterBar
                label="Filter applicants"
                search={{ value: query, onChange: setQuery, placeholder: 'Name or handle', maxLength: 80 }}
                facets={facets}
                count={{ shown: null, noun: 'applicants', nounOne: 'applicant', order: filter.view === 'board' ? 'oldest first' : 'newest first', narrowedOnly: true }}
                view={(
                    <Segmented
                        label="Show as"
                        size="sm"
                        options={[{ value: 'board', label: 'Board' }, { value: 'list', label: 'List' }]}
                        value={filter.view}
                        // The board draws the open applications alone, so On hold or Decided gives way to Any there.
                        onChange={(v) => setFilter((f) => (v === 'board' ? { ...f, view: 'board', state: listOnly(f.state) ? null : f.state } : { ...f, view: 'list' }))}
                    />
                )}
                onClearAll={() => { setQuery(''); setFilter((f) => ({ ...ALL, view: f.view })); }}
            />

            {notice && (
                <div role="alert" className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-[9px] border border-line bg-panel px-3 py-2" data-recruitment-notice={notice.stale ? 'stale' : 'refused'}>
                    <span className={cx('text-[12.5px]', notice.stale ? 'text-warn' : 'text-risk')}>{notice.words}</span>
                    {notice.stale && <ActionButton variant="link" size="sm" className="max-md:min-h-11" onClick={() => { setNotice(null); reread(); }}>Reload</ActionButton>}
                </div>
            )}

            {filter.view === 'board' ? (
                board.status === 'error' && board.read === null ? (
                    <ReadFailed what="the recruitment board" onRetry={readBoard} />
                ) : board.read === null ? (
                    <BoardSkeleton columns={stages.length > 0 ? stages.length : 4} />
                ) : stages.length === 0 ? (
                    <p className="py-8 text-[13px] text-mute">{"This organisation's pipeline isn't set up yet."}</p>
                ) : (
                    <>
                        {board.status === 'error' && <ReadFailed what="the board" words="Couldn't refresh. This is what was read last." onRetry={readBoard} />}
                        <StageBoard
                            label="Recruitment board"
                            stages={stageDefs}
                            cards={cards}
                            onMove={onMove}
                            onOpen={onOpen}
                            outcomes={outcomes}
                            outcomesNote="A decline asks for a reason and one line they may be shown."
                        />
                        {!whole && <p className="text-[12.5px] text-mute" data-board-cut="">The board shows the oldest open applications it can hold. List has every one.</p>}
                        {boardUnfiltered && boardRows.length === 0 && <p className="text-[12.5px] text-mute" data-board-empty="">No open applications.</p>}
                        {boardUnfiltered && whole && held > 0 && boardRows.every(isOnHold) && (
                            <p className="flex flex-wrap items-center gap-x-2 text-[13px] text-mute" data-board-all-held="">
                                <span>{`No one is in the pipeline. ${held} on hold.`}</span>
                                <ActionButton variant="link" size="sm" className="max-md:min-h-11" onClick={() => setFilter((f) => ({ ...f, view: 'list', state: 'held' }))}>Show on hold</ActionButton>
                            </p>
                        )}
                    </>
                )
            ) : list.status === 'error' && list.rows.length === 0 ? (
                <ReadFailed what="the applicants" onRetry={list.retry} />
            ) : list.status === 'loading' && list.rows.length === 0 ? (
                <ListSkeleton />
            ) : (
                <>
                    <RowTable<RecruitmentRowView>
                        caption={listCaption(filter.state)}
                        columns={columns}
                        rows={list.rows}
                        rowKey={(r) => r.id}
                        onRowClick={(r) => onOpen(r.id)}
                        emptyState={listEmptyWords(filter.state, narrowed)}
                    />
                    {list.status === 'error' && <ReadFailed what="the next page" onRetry={list.retry} />}
                    <Pager
                        page={list.page}
                        pages={null}
                        hasNext={list.hasOlder}
                        unsure={list.unsure}
                        busy={list.status === 'loading'}
                        noun="applicants"
                        nounOne="applicant"
                        onPage={(n) => (n > list.page ? list.older() : list.newer())}
                        size={size}
                        onSize={setSize}
                        focusRef={headRef}
                        label="Applicant pages"
                    />
                </>
            )}

            {recruiter && (
                <>
                    <DeclineDialog
                        open={declining !== null}
                        applicant={applicant(declining)}
                        cooldownDays={p.cooldownDays}
                        now={now}
                        act={act}
                        onDone={(words) => { setDeclining(null); afterDecision(words); }}
                        onClose={() => setDeclining(null)}
                    />
                    <AcceptDialog
                        open={accepting !== null}
                        applicant={accepting ? {
                            caseId: accepting.id,
                            name: nameOf(accepting),
                            stageId: accepting.stageId,
                            internal: isInternalCard(accepting),
                            hasAccount: accepting.subject.userId !== null,
                            positions: accepting.subject.userId !== null ? positionsOf(accepting.subject.userId) : [],
                        } : null}
                        memberCount={p.memberCount}
                        memberLimit={p.memberLimit}
                        act={act}
                        onAdvertise={p.onAdvertise}
                        can={can}
                        lists={p.placementLists}
                        loadDecide={p.loadDecide}
                        onChangeOnboarding={p.onChangeOnboarding}
                        now={now}
                        onDone={afterDecision}
                        onClose={() => setAccepting(null)}
                    />
                </>
            )}
        </section>
    );
}
