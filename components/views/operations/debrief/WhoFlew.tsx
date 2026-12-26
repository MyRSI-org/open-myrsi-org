import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { HydratedOperation, MemberChipData } from '../../../../types';
import { useOperations } from '../../../../contexts/OperationsContext';
import { useMembers } from '../../../../contexts/MembersContext';
import { useNotification } from '../../../../contexts/NotificationContext';
import { ActionButton, FilterBar, Pager, SkeletonRows, usePagedRows, usePageSize } from '../../../shared/ui';
import { SKELETON_DELAY_MS } from '../../../shared/ui/surface/useShownAfter';
import MemberChip from '../../../shared/ui/surface/MemberChip';
import MonoLabel from '../../../shared/ui/surface/MonoLabel';
import Popover from '../../../shared/ui/surface/Popover';
import Segmented from '../../../shared/ui/surface/Segmented';
import { cx } from '../../../shared/ui/surface/cx';
import { grouped } from '../../../shared/ui/surface/filterKit';
import { toChipData } from '../../../../lib/memberChip';
import { OPS_BAR_AT, OPS_GLANCE, OPS_SEARCH_AT, useHeadingRef } from '../opsLists';
import { DebriefPanel, QuietLine } from './debriefParts';
import {
    DEBRIEF_COPY,
    HAND_MARKS,
    MARK_WORDS,
    ONE_TAP_MARKS,
    clockWords,
    foldMarkedRows,
    handMarkOf,
    markedOnPageOne,
    seatLogStateOf,
    whoFlewRows,
    type DebriefAbilities,
    type HandMark,
    type WhoFlewRow,
} from './debriefModel';
import { announceDetailChanged, refusalWords } from './debriefClient';

/** Who flew's quick row: everyone, the members who never sat, the late joiners. */
type WhoFlewShow = 'all' | 'never' | 'late';

const FOCUS = 'outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-line';

/** The id the open list's panel carries (its Pager returns the focus there). */
const PANEL_ID = 'debrief-who-flew';

export interface WhoFlewProps {
    operation: HydratedOperation;
    abilities: DebriefAbilities;
    /**
     * The rail's glance (given `onAll`): six rows by the drawn fold (the seatless and the late kept in view), then
     * "All N", which opens the whole list in the wide column. Without `onAll`, the whole list: the kit filter bar
     * and Pager, with `onClose` to fold it back into the rail.
     */
    onAll?: () => void;
    onClose?: () => void;
    /** The glance comes back from the whole list: "All N" takes the focus again. */
    returning?: boolean;
}

/**
 * "Who flew · from seat claims". The members who said "I'm in" and never took a seat come FIRST: they count as
 * having taken part and are payees until command marks them, so the staff get a one-tap mark on each (Attended ·
 * Late · No show; Excused in the full menu) until the debrief locks. Then every member who held a seat, the seat
 * they held longest and for how long, the late joiners after the rest; their mark is a quiet glyph that opens the
 * same menu. Times are the seat log's, never a check-in, and nobody is listed when the log cannot vouch. Marks
 * are the staff's to read and give (hidden from everyone else).
 *
 * The rail is a glance: folded to six as drawn, the seatless and the late kept in view (foldMarkedRows), then "All 38"
 * opens the whole list in the debrief's wide column: the kit filter bar past six rows (Everyone, No seat, Joined late,
 * counted under the search; a search past twelve) and the kit Pager, page 1 holding the seatless and the late by the
 * same rule (markedOnPageOne), however long the roster (it can hold 500). Nothing on the bar reads a mark: what a
 * filter shows, everyone sees. One number on the card: everyone listed, then how many took a seat.
 */
export default function WhoFlew({ operation, abilities, onAll, onClose, returning = false }: WhoFlewProps) {
    const { memberById } = useMembers();
    const state = seatLogStateOf(operation);
    const flew = operation.debrief?.whoFlew.length ?? 0;
    const rows = useMemo(() => whoFlewRows(operation), [operation]);
    const people = useMemo(() => new Map(operation.participants.map((p) => [p.userId, p])), [operation.participants]);
    const personOf = useCallback((userId: number): MemberChipData | null => {
        const known = memberById.get(userId);
        const p = people.get(userId);
        return known ? toChipData(known) : p?.user ? toChipData(p.user) : null;
    }, [memberById, people]);
    const glance = onAll !== undefined;

    const counted = state === 'logged' || state === 'empty';
    const close = !glance && onClose
        ? <ActionButton variant="ghost" size="sm" onClick={onClose} data-testid="debrief-who-flew-close">Show fewer</ActionButton>
        : null;
    const aside = counted || close
        ? (
            <>
                {counted && (
                    <MonoLabel size="xs" tone="faint" className="tabular-nums">
                        {rows.length !== flew ? `${grouped(rows.length)} · ${grouped(flew)} took a seat` : `${grouped(flew)} took a seat`}
                    </MonoLabel>
                )}
                {close}
            </>
        )
        : undefined;

    return (
        <DebriefPanel
            title="Who flew"
            dense={glance}
            id={PANEL_ID}
            tabIndex={glance ? undefined : -1}
            data-testid="debrief-who-flew"
            data-mode={glance ? 'glance' : 'all'}
            className={glance ? undefined : 'outline-hidden motion-safe:animate-rise'}
            aside={aside}
        >
            {state === 'reading' && <SkeletonRows rows={4} bar="h-9" label={DEBRIEF_COPY.reading} delay={SKELETON_DELAY_MS} />}
            {state === 'unavailable' && <QuietLine icon="fa-circle-exclamation">{DEBRIEF_COPY.factsUnavailable}</QuietLine>}
            {state === 'not_logged' && <QuietLine icon="fa-clock-rotate-left">{DEBRIEF_COPY.seatsNotLogged}</QuietLine>}
            {state === 'empty' && <QuietLine>{DEBRIEF_COPY.nobodySeated}</QuietLine>}
            {glance
                ? <WhoFlewGlance operation={operation} abilities={abilities} rows={rows} personOf={personOf} people={people} onAll={onAll} returning={returning} spaced={state === 'empty'} />
                : <WhoFlewAll operation={operation} abilities={abilities} rows={rows} personOf={personOf} people={people} spaced={state === 'empty'} />}
        </DebriefPanel>
    );
}

interface ListProps {
    operation: HydratedOperation;
    abilities: DebriefAbilities;
    rows: readonly WhoFlewRow[];
    personOf: (userId: number) => MemberChipData | null;
    people: Map<number, HydratedOperation['participants'][number]>;
    /** A line ("Nobody took a seat") sits above the list. */
    spaced: boolean;
}

/** The rows themselves, the hairline between the seatless and the rest where both are drawn. */
function WhoFlewList({ operation, abilities, rows, personOf, people, className }: Omit<ListProps, 'spaced'> & { className?: string }) {
    const firstFlown = rows.findIndex((r) => r.kind === 'flew');
    return (
        <ul className={cx('flex flex-col gap-2', className)}>
            {rows.map((r, i) => {
                const p = people.get(r.userId);
                return (
                    <WhoFlewItem
                        key={`${r.kind}-${r.userId}`}
                        operationId={operation.id}
                        row={r}
                        person={personOf(r.userId)}
                        current={handMarkOf(p?.attendanceStatus)}
                        staff={abilities.staff}
                        canMark={abilities.editDebrief && !!p}
                        divide={i === firstFlown && i > 0}
                    />
                );
            })}
        </ul>
    );
}

/** The rail's glance: the drawn fold to six, then "All N" (the whole list, in the wide column). */
function WhoFlewGlance({ onAll, returning, spaced, ...list }: ListProps & { onAll: () => void; returning: boolean }) {
    const allRef = useRef<HTMLButtonElement>(null);
    // Only on the way back from the whole list (the glance mounts again then): "All N" takes the focus again.
    const backRef = useRef(returning);
    const shown = foldMarkedRows(list.rows, OPS_GLANCE).visible;
    useEffect(() => {
        if (backRef.current) allRef.current?.focus();
    }, []);
    return (
        <>
            {shown.length > 0 && <WhoFlewList {...list} rows={shown} className={spaced ? 'mt-3' : undefined} />}
            {list.rows.length > shown.length && (
                <button
                    ref={allRef}
                    type="button"
                    onClick={onAll}
                    data-testid="debrief-who-flew-all"
                    className={cx('mt-[13px] font-mono text-[10px] font-medium uppercase tracking-[0.1em] text-accent hover:text-accent-hover', FOCUS)}
                >
                    All {grouped(list.rows.length)} →
                </button>
            )}
        </>
    );
}

/** The whole list in the wide column: the kit filter bar past six rows and the kit Pager, the marked rows on page 1. */
function WhoFlewAll({ spaced, ...list }: ListProps) {
    const { rows, personOf } = list;
    const [show, setShow] = useState<WhoFlewShow>('all');
    const [term, setTerm] = useState('');
    const [pageSize, setPageSize] = usePageSize('ops.whoFlew');
    const t = term.trim().toLowerCase();
    const searched = useMemo(() => (t ? rows.filter((r) => (personOf(r.userId)?.name ?? '').toLowerCase().includes(t)) : rows), [rows, t, personOf]);
    const never = searched.filter((r) => r.kind === 'never').length;
    const late = searched.filter((r) => r.late).length;
    const shown = useMemo(
        () => markedOnPageOne(show === 'never' ? searched.filter((r) => r.kind === 'never') : show === 'late' ? searched.filter((r) => r.late) : searched, pageSize),
        [show, searched, pageSize],
    );
    // A choice is offered while the list holds any (not only under the search), so typing never takes the row away.
    const quick = [
        { key: 'all', label: 'Everyone', count: searched.length },
        ...(rows.some((r) => r.kind === 'never') || show === 'never' ? [{ key: 'never', label: DEBRIEF_COPY.noSeat, count: never }] : []),
        ...(rows.some((r) => r.late) || show === 'late' ? [{ key: 'late', label: 'Joined late', count: late }] : []),
    ];
    const narrowed = show !== 'all' || t !== '';
    const clearAll = () => { setShow('all'); setTerm(''); };
    const paged = usePagedRows(shown, pageSize, `${show}|${t}`);
    const headRef = useHeadingRef(PANEL_ID);
    const bar = rows.length > OPS_BAR_AT || narrowed;
    useEffect(() => {
        // Opened from the rail: the list takes the focus where it now stands.
        const el = document.getElementById(PANEL_ID);
        el?.focus();
        el?.scrollIntoView?.({ block: 'nearest' });
    }, []);
    return (
        <>
            {bar && (
                <FilterBar
                    label="Filter who flew"
                    className={spaced ? 'mt-3 mb-3' : 'mb-3'}
                    search={rows.length > OPS_SEARCH_AT || term !== '' ? { value: term, onChange: setTerm, placeholder: 'Name', label: 'Find who flew' } : undefined}
                    quick={quick.length > 1 ? { label: 'Show', options: quick, value: show, onChange: (k) => setShow(k as WhoFlewShow), defaultValue: 'all' } : undefined}
                    count={{ shown: shown.length, total: rows.length, noun: 'members', nounOne: 'member', narrowedOnly: true }}
                    onClearAll={clearAll}
                />
            )}
            {rows.length > 0 && shown.length === 0 && (
                <p className="text-[12.5px] text-dim" data-testid="who-flew-no-match">Nobody matches.</p>
            )}
            {paged.rows.length > 0 && (
                <WhoFlewList key={paged.page} {...list} rows={paged.rows} className={cx('motion-safe:animate-rise', spaced && !bar && 'mt-3')} />
            )}
            {shown.length > 0 && (
                <Pager docked
                    page={paged.page}
                    pages={paged.pages}
                    total={paged.total}
                    noun="members"
                    nounOne="member"
                    onPage={paged.setPage}
                    size={pageSize}
                    onSize={setPageSize}
                    focusRef={headRef}
                    label="Who flew pages"
                    className="-mx-[21px] -mb-[19px] mt-[14px]"
                />
            )}
        </>
    );
}

/** One row: the member, the seat-log line, and (staff, before the lock) the mark. */
function WhoFlewItem({ operationId, row, person, current, staff, canMark, divide }: {
    operationId: string;
    row: WhoFlewRow;
    person: MemberChipData | null;
    current: HandMark | null;
    staff: boolean;
    canMark: boolean;
    /** A hairline between the seatless and the rest, only where both are drawn. */
    divide: boolean;
}) {
    const writer = useMarkWriter(operationId, row.userId, current);
    const name = person?.name ?? 'this member';
    return (
        <li
            className={cx(
                'flex min-w-0 flex-col gap-2 motion-safe:transition-opacity duration-150 starting:opacity-0',
                divide && 'mt-1 border-t border-line-2 pt-3',
            )}
            data-testid={`who-flew-${row.userId}`}
            data-kind={row.kind}
        >
            <div className="flex min-w-0 items-center gap-2">
                <MemberChip userId={row.userId} person={person} density="row" meta={<RowMeta row={row} mark={staff ? writer.shown : null} />} className="min-w-0 flex-1" />
                {canMark && <AttendanceMenu name={name} writer={writer} quiet={row.kind === 'never'} />}
            </div>
            {canMark && row.kind === 'never' && (
                <Segmented
                    size="sm"
                    label={`Attendance for ${name}`}
                    options={ONE_TAP_MARKS}
                    value={writer.shown ?? ''}
                    onChange={(v) => { void writer.pick(v); }}
                    aria-busy={writer.busy || undefined}
                    data-testid={`one-tap-mark-${row.userId}`}
                    className={cx('ml-9 self-start', writer.busy && 'pointer-events-none opacity-60')}
                />
            )}
        </li>
    );
}

/**
 * The drawing's second line, upper-case mono: "ESCORT LEAD · 1:58", "JOINED LATE · 1:24", "NO SEAT · 0:38" (a
 * seatless row's time is its roster time, as drawn). The staff read a seatless row's mark after it.
 */
function RowMeta({ row, mark }: { row: WhoFlewRow; mark: HandMark | null }) {
    if (row.kind === 'never') {
        return (
            <span className="uppercase">
                <span className={mark === null || mark === 'No Show' ? 'text-alert' : undefined}>{DEBRIEF_COPY.noSeat}</span>
                {' · '}{clockWords(row.minutes)}
                {mark !== null && <>{' · '}<span className={mark === 'No Show' ? 'text-alert' : 'text-ink-2'}>{MARK_WORDS[mark]}</span></>}
            </span>
        );
    }
    if (row.late) return <span className="uppercase"><span className="text-warn">Joined late</span> · {clockWords(row.minutes)}</span>;
    return <span className="uppercase">{row.where ? `${row.where} · ` : ''}{clockWords(row.minutes)}</span>;
}

interface MarkWriter {
    busy: boolean;
    /** The mark to draw: the one just chosen while its write is in flight or unread, else the read's. */
    shown: HandMark | null;
    pick: (next: string) => Promise<void>;
}

/**
 * One member's mark writes (both controls on a row share it): the chosen mark shows at once until the detail
 * read lands it, or the server refuses and the old one comes back with the refusal in words. One write at a
 * time; a mark picked while one is in flight (an arrow through the radio group) waits, and only the last one
 * picked is written after it.
 */
function useMarkWriter(operationId: string, userId: number, current: HandMark | null): MarkWriter {
    const { updateOperationParticipant } = useOperations();
    const { addToast } = useNotification();
    const [busy, setBusy] = useState(false);
    const [pending, setPending] = useState<{ from: HandMark | null; to: HandMark } | null>(null);
    const inFlightRef = useRef(false);
    const queuedRef = useRef<HandMark | null>(null);
    const latestRef = useRef(current);
    useEffect(() => { latestRef.current = current; }, [current]);
    // A pending choice stands while its writes run, then only while the read still says what it said when
    // the last one landed (another officer's later mark wins).
    const shown = pending && (busy || pending.from === current) ? pending.to : current;

    const pick = async (next: string) => {
        const mark = handMarkOf(next);
        if (!mark || mark === shown) return;
        setPending({ from: latestRef.current, to: mark });
        if (inFlightRef.current) {
            queuedRef.current = mark;
            return;
        }
        inFlightRef.current = true;
        setBusy(true);
        let write: HandMark | null = mark;
        try {
            while (write) {
                const sent: HandMark = write;
                await updateOperationParticipant(operationId, userId, { attendanceStatus: sent });
                announceDetailChanged(operationId);
                const then: HandMark | null = queuedRef.current;
                queuedRef.current = null;
                write = then !== null && then !== sent ? then : null;
                if (write === null) setPending({ from: latestRef.current, to: sent });
            }
        } catch (e) {
            queuedRef.current = null;
            setPending(null);
            addToast('Not marked', null, '', { variant: 'error', description: refusalWords(e) });
        } finally {
            inFlightRef.current = false;
            setBusy(false);
        }
    };
    return { busy, shown, pick };
}

/** Each hand mark's glyph: a marked row is a quiet icon (the word is its name and its title); colour carries nothing. */
const MARK_ICON: Record<HandMark, string> = {
    Attended: 'fa-user-check',
    Late: 'fa-user-clock',
    Excused: 'fa-user-minus',
    'No Show': 'fa-user-xmark',
};

/**
 * The full mark menu (all four). On a seat-log row it IS the control: an unmarked row wears a dashed "Mark", a
 * marked one a quiet glyph. On a seatless row (`quiet`) the one-tap marks lead and this is the small "more" for
 * Excused, a glyph whatever the mark.
 */
function AttendanceMenu({ name, writer, quiet }: { name: string; writer: MarkWriter; quiet: boolean }) {
    const { busy, shown, pick } = writer;
    const [open, setOpen] = useState(false);
    const choose = (m: HandMark) => {
        setOpen(false);
        void pick(m);
    };
    const glyph = cx(
        'flex-none grid size-7 place-items-center rounded-md text-faint hover:bg-ghost hover:text-ink motion-safe:transition-colors duration-150',
        busy && 'opacity-60 pointer-events-none',
        FOCUS,
    );

    return (
        <Popover
            role="menu"
            label={`Attendance for ${name}`}
            placement="bottom-end"
            open={open}
            onOpenChange={setOpen}
            className="w-40"
            trigger={(t) => (quiet ? (
                <button type="button" {...t} aria-label={`More marks for ${name}`} title="More marks" className={glyph}>
                    <i className="fa-solid fa-ellipsis text-[11px]" aria-hidden="true" />
                </button>
            ) : shown ? (
                <button type="button" {...t} aria-label={`Attendance for ${name}: ${MARK_WORDS[shown]}`} title={MARK_WORDS[shown]} className={glyph}>
                    <i className={cx('fa-solid text-[11px]', MARK_ICON[shown])} aria-hidden="true" />
                </button>
            ) : (
                <button
                    type="button"
                    {...t}
                    aria-label={`Attendance for ${name}: not marked`}
                    className={cx(
                        'flex-none inline-flex items-center gap-1 rounded-[5px] border border-dashed border-line-strong px-[7px] py-[6px] font-mono text-[9px] font-bold uppercase leading-none tracking-[0.08em] text-dim hover:text-ink motion-safe:transition-colors duration-150',
                        busy && 'opacity-60 pointer-events-none',
                        FOCUS,
                    )}
                >
                    Mark
                    <i className="fa-solid fa-chevron-down text-[7px]" aria-hidden="true" />
                </button>
            ))}
        >
            {HAND_MARKS.map((m) => (
                <button
                    key={m}
                    type="button"
                    role="menuitemradio"
                    aria-checked={m === shown}
                    onClick={() => choose(m)}
                    className={cx('flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-left text-[12.5px] text-ink-2 hover:bg-ghost hover:text-ink', FOCUS)}
                >
                    <i className={cx('fa-solid fa-check w-3 text-[10px]', m === shown ? 'text-accent' : 'invisible')} aria-hidden="true" />
                    {MARK_WORDS[m]}
                </button>
            ))}
        </Popover>
    );
}
