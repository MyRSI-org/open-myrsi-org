import React, { useMemo, useState } from 'react';
import type { HydratedOperation } from '../../../../types';
import { ActionButton, Chip, FilterBar, MemberChip, MonoLabel, Pager, Popover, usePagedRows, usePageSize } from '../../../shared/ui';
import { cx } from '../../../shared/ui/surface/cx';
import { useAuth } from '../../../../contexts/AuthContext';
import { useData } from '../../../../contexts/DataContext';
import { useOperations } from '../../../../contexts/OperationsContext';
import { useNotification } from '../../../../contexts/NotificationContext';
import { opRefusalOf } from '../../../../lib/operations/refusal';
import { ROOM_FOR_MAX } from '../../../../lib/operations/phase';
import ManageParticipantModal from '../../../modals/ManageParticipantModal';
import { announceDetailChanged } from '../debrief/debriefClient';
import { lockStateOf } from '../debrief/debriefModel';
import { useNow } from '../../../../hooks/useNow';
import type { OpAbilities } from '../shell/shellModel';
import { FOCUS, PlanSectionCard } from '../plan/planParts';
import { RowRefusal } from '../plan/inPlace';
import { opFieldWrite } from '../plan/inPlaceWrite';
import AutoField from '../../../shared/ui/surface/AutoField';
import { mayActFor, seatActorOf, seatBoardModel, type SeatCell } from '../seats/seatModel';
import AddPeople, { SeatMenu } from './AddPeople';
import PartnerPeople from '../../alliances/operations/PartnerPeople';
import { jumpTo } from './jump';
import {
    answersOf, filterRoster, intentLine, readyShown, rosterOf, rosterOrgOptions, rosterSummaryOf, type RosterFilter, type RosterRow, type RosterSummary,
} from './rosterModel';
import { OPS_BAR_AT, OPS_SEARCH_AT, useHeadingRef } from '../opsLists';
import { guestCertWords } from '../opGuests';
const TILE = 'flex min-w-0 flex-col gap-1.5 rounded-[11px] border border-line bg-ground px-3.5 py-3';

/**
 * The roster: Admin & Logistics' spine. Everyone who said I'm in, seated or not, with their seat, the role they would
 * like, ready, the lead and the deputies, and an ally's org; the Maybe and Can't answers in their own short lists,
 * never on the roster's count. Command adds and seats in one step ("Add people", and a "Seat" menu on each row); the
 * staff set Room for N and the attendance marks; a member marks themself ready before go-live. An accepted ally's
 * officer adds, seats and takes off their own org's members only. Every control is absent, never greyed, for a viewer
 * the server would refuse.
 */
/** The org's own roster, and under it the people partners send from their servers. */
export default function RosterPanel(props: React.ComponentProps<typeof OurRoster>) {
    const { operation } = props;
    return (
        <div className="flex flex-col gap-4">
            <OurRoster {...props} />
            {(operation.alliedOrgs ?? []).length > 0 && operation.fromPartners !== undefined && <PartnerPeople guests={operation.fromPartners} />}
        </div>
    );
}

function OurRoster({ operation, abilities }: { operation: HydratedOperation; abilities: OpAbilities }) {
    const { currentUser } = useAuth();
    const { removeOperationParticipant, toggleParticipantReady, assignSeat, unassignSeat } = useOperations();
    const { confirm } = useNotification();
    const me = abilities.meId ?? currentUser?.id ?? null;
    const seats = useMemo(() => seatBoardModel(operation, me), [operation, me]);
    const rows = useMemo(() => rosterOf(operation, me, seats), [operation, me, seats]);
    const summary = rosterSummaryOf(operation, rows, seats);
    const answers = abilities.staff ? answersOf(operation) : null;
    const actor = seatActorOf(operation, currentUser?.organizationId);
    const commands = !abilities.concluded && (actor.staff || actor.deputy || actor.allyOfficer);
    // Adding is money class on the server (until the debrief locks): after the close the staff still add someone who
    // flew and was missed (a payee by default), until the lock or the settlement.
    const locked = lockStateOf(operation, useNow(60_000).getTime()).locked;
    const canAdd = !abilities.concluded
        ? (abilities.staff && abilities.host) || abilities.deputy || abilities.allyOfficer
        : abilities.staff && abilities.host && !locked && !operation.settledAt;
    const showReady = readyShown(operation.status);
    const mine = rows.find((r) => r.self) ?? null;

    const [adding, setAdding] = useState(false);
    const [marking, setMarking] = useState<HydratedOperation['participants'][number] | null>(null);
    const [filter, setFilter] = useState<RosterFilter>('all');
    const [term, setTerm] = useState('');
    const [org, setOrg] = useState<string | null>(null);
    const [pageSize, setPageSize] = usePageSize('ops.roster');
    // Not ready is offered only while ready shows (Scheduled, Active): a status move that takes it away takes its
    // filter too, so the list is never narrowed by a pill that is not drawn.
    if (filter === 'notready' && !showReady) setFilter('all');
    const [pending, setPending] = useState<string | null>(null);
    const [notice, setNotice] = useState<{ tone: 'ok' | 'risk'; text: string } | null>(null);

    const run = async (key: string, fn: () => Promise<unknown>, done?: string) => {
        setPending(key);
        setNotice(null);
        try {
            await fn();
            if (done) setNotice({ tone: 'ok', text: done });
        } catch (e) {
            setNotice({ tone: 'risk', text: opRefusalOf(e).message });
        } finally {
            setPending(null);
            announceDetailChanged(operation.id);
        }
    };
    const remove = async (r: RosterRow) => {
        const ok = await confirm({ title: `Take ${r.name} off this operation?`, message: r.seatWords ? 'Their seat goes with them.' : 'They come off the roster.', confirmText: 'Take them off', variant: 'danger' });
        if (!ok) return;
        void run(`remove-${r.userId}`, () => removeOperationParticipant(operation.id, r.userId), `${r.name} is off the operation.`);
    };
    const seat = (r: RosterRow, cell: SeatCell) => run(`seat-${r.userId}`, () => assignSeat(operation.id, cell.slot.id, r.userId), `${r.name} is seated: ${cell.where}.`);
    const unseat = (r: RosterRow) => run(`unseat-${r.userId}`, () => unassignSeat(operation.id, r.userId), `${r.name} is unseated.`);
    const ready = () => run('ready', () => toggleParticipantReady(operation.id), mine?.ready ? 'Marked not ready.' : "You're ready.");

    // The kit filter bar: the quick row (All, No seat, Not ready) counted under the search and the Org facet; the Org
    // facet, only while an ally's members are on it, counted under the quick row and the search; a search past twelve.
    // Only roster rows are filtered: the Maybe and Can't answers are the staff's alone and never searched here.
    const filtered = useMemo(() => filterRoster(rows, filter, term, org), [rows, filter, term, org]);
    const quickBase = useMemo(() => filterRoster(rows, 'all', term, org), [rows, term, org]);
    const orgBase = useMemo(() => filterRoster(rows, filter, term, null), [rows, filter, term]);
    const orgOptions = useMemo(() => rosterOrgOptions(rows, orgBase), [rows, orgBase]);
    const filterOptions = [
        { key: 'all', label: 'All', count: quickBase.length },
        { key: 'noseat', label: 'No seat', count: quickBase.filter((r) => !r.seatWords).length },
        ...(showReady ? [{ key: 'notready', label: 'Not ready', count: quickBase.filter((r) => !r.ready).length }] : []),
    ];
    const narrowed = filter !== 'all' || term.trim() !== '' || org !== null;
    const clearAll = () => { setFilter('all'); setTerm(''); setOrg(null); };
    const paged = usePagedRows(filtered, pageSize, `${filter}|${term.trim().toLowerCase()}|${org ?? ''}`);
    const headRef = useHeadingRef('roster-heading');
    const waiting = commands ? seats.asks.length : 0;

    return (
        <PlanSectionCard
            id="roster"
            title="Roster"
            aside={canAdd ? (
                <ActionButton size="sm" icon={<i className="fa-solid fa-user-plus" />} onClick={() => setAdding(true)} data-testid="roster-add">Add people</ActionButton>
            ) : undefined}
        >
            <div className="flex flex-col gap-4">
                <p className="text-[13px] font-semibold text-ink" data-testid="roster-intents">
                    {intentLine(summary)}
                    {(summary.maybe === null || summary.cant === null) && (
                        <span className="ml-2 font-normal text-dim" data-testid="roster-answers-unread">Couldn&apos;t read the Maybe and Can&apos;t answers.</span>
                    )}
                </p>
                <Tiles summary={summary} showReady={showReady} operation={operation} canEditRoom={abilities.editSettings}
                    onNoSeat={commands && summary.noSeat > 0 ? () => setFilter('noseat') : undefined} />

                {waiting > 0 && (
                    <button type="button" onClick={() => jumpTo('seat-asks')} data-testid="roster-asks-waiting"
                        className={cx('flex items-center gap-2.5 rounded-[11px] border border-accent-line bg-accent-soft/50 px-3.5 py-2.5 text-left text-[12.5px] font-semibold text-accent hover:bg-accent-soft motion-safe:animate-rise', FOCUS)}>
                        <i className="fa-solid fa-hand text-[12px]" aria-hidden="true" />
                        {waiting === 1 ? '1 seat request is waiting' : `${waiting} seat requests are waiting`}
                        <i className="fa-solid fa-arrow-down ml-auto text-[11px]" aria-hidden="true" />
                    </button>
                )}

                {/* Your own row, only when it has something to do: a seat to take, or ready from Scheduled. */}
                {mine && !abilities.concluded && (showReady || (!mine.seatWords && seats.openSeats.length > 0)) && (
                    <div data-op-home="prelive-ready" data-testid="roster-me"
                        className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-[11px] border border-line bg-ground px-3.5 py-2.5">
                        <i className={cx('fa-solid text-[12px]', mine.ready ? 'fa-circle-check text-ok' : 'fa-chair text-dim')} aria-hidden="true" />
                        <p className="min-w-[150px] flex-1 text-[12.5px] text-ink-2">
                            You&apos;re in · <span className="text-ink">{mine.seatWords ?? 'No seat'}</span>
                        </p>
                        {!mine.seatWords && seats.openSeats.length > 0 && (
                            <ActionButton variant="link" size="sm" onClick={() => jumpTo('seats')} trailing={<i className="fa-solid fa-arrow-down" />}>Take a seat</ActionButton>
                        )}
                        {showReady && (
                            <button type="button" aria-pressed={mine.ready} onClick={() => { void ready(); }} aria-busy={pending === 'ready' || undefined} data-testid="roster-ready"
                                className={cx('inline-flex min-h-9 items-center gap-2 rounded-lg border px-3 text-[12.5px] font-semibold motion-safe:transition-[background-color,border-color,color,scale] duration-150 active:scale-[0.97]',
                                    mine.ready ? 'border-ok/50 bg-ok/12 text-ok' : 'border-line bg-panel text-mute hover:border-line-strong hover:text-ink', FOCUS)}>
                                <i className={cx('fa-solid text-[11px]', mine.ready ? 'fa-check' : 'fa-circle')} aria-hidden="true" />
                                {mine.ready ? 'Ready' : 'Mark me ready'}
                            </button>
                        )}
                    </div>
                )}

                <p role="status" aria-live="polite" className={cx('text-[12.5px] empty:hidden', notice?.tone === 'risk' ? 'text-risk' : 'text-ok')} data-testid="roster-notice">
                    {notice && <span key={notice.text} className="inline-block motion-safe:transition-[opacity,translate] motion-safe:duration-200 motion-safe:starting:opacity-0 motion-safe:starting:-translate-y-1">{notice.text}</span>}
                </p>

                {/* The kit filter bar. A filter picked from a tile ("N in without a seat") keeps its way back, however
                    short the roster. */}
                {(rows.length > OPS_BAR_AT || narrowed) && (
                    <FilterBar
                        label="Filter the roster"
                        search={rows.length > OPS_SEARCH_AT || term !== ''
                            ? { value: term, onChange: setTerm, placeholder: 'Name or role', label: 'Find on the roster' }
                            : undefined}
                        facets={orgOptions.length > 0 || org !== null ? [{
                            key: 'org',
                            name: 'Org',
                            icon: 'fa-handshake',
                            value: org,
                            onChange: (v) => setOrg(v === null ? null : String(v)),
                            options: orgOptions,
                            anyCount: orgBase.length,
                        }] : []}
                        quick={{ label: 'Show', options: filterOptions, value: filter, onChange: (k) => setFilter(k as RosterFilter), defaultValue: 'all' }}
                        count={{ shown: filtered.length, total: rows.length, noun: 'members', nounOne: 'member', order: 'lead and deputies first, then by name', narrowedOnly: true }}
                        onClearAll={clearAll}
                    />
                )}

                {rows.length === 0 ? (
                    <p className="text-[12.5px] text-dim">Nobody yet. A member who says I&apos;m in is on it.</p>
                ) : filtered.length === 0 ? (
                    <p className="text-[12.5px] text-dim" data-testid="roster-no-match">Nobody matches.</p>
                ) : (
                    <div className="flex flex-col">
                        <ul key={paged.page} className="grid gap-px overflow-hidden rounded-[11px] border border-line bg-line-2 motion-safe:animate-rise" aria-label="On the roster">
                            {paged.rows.map((r) => {
                                const p = (operation.participants ?? []).find((x) => x.userId === r.userId && !x.timeLeft);
                                const forThem = commands && mayActFor(actor, r);
                                // Taking someone off: the staff (never the lead, never once settled); an ally's officer their own.
                                const canRemove = !r.lead && !operation.settledAt && ((abilities.staff && abilities.host) || (abilities.allyOfficer && mayActFor(actor, r)));
                                return (
                                    <li key={r.userId} className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2 bg-panel px-3.5 py-2.5" data-testid="roster-row" data-user={r.userId}>
                                        <MemberChip userId={r.userId} person={{ id: r.userId, name: r.name, avatarUrl: r.avatarUrl }} density="row"
                                            meta={[r.seatWords ?? 'No seat', guestCertWords(p?.guest)].filter(Boolean).join(' · ')} className="min-w-0 flex-1 basis-[180px]" />
                                        <RowBadges row={r} showReady={showReady} showMark={abilities.staff} showPaid={abilities.staff || r.self} />
                                        {(forThem || abilities.staff || canRemove) && (
                                            <span className="ml-auto flex shrink-0 items-center gap-1">
                                                {forThem && seats.openSeats.length > 0 && (
                                                    <SeatMenu seats={seats.openSeats} label={`${r.seatWords ? 'Move' : 'Seat'} ${r.name}`} text={r.seatWords ? 'Move' : 'Seat'} quiet
                                                        busy={pending === `seat-${r.userId}`} onPick={(cell) => { void seat(r, cell); }} />
                                                )}
                                                {forThem && r.seatWords && (
                                                    <button type="button" onClick={() => { void unseat(r); }} aria-label={`Unseat ${r.name}`}
                                                        className={cx('rounded-sm px-1.5 font-mono text-[10px] uppercase tracking-[0.1em] text-dim hover:text-ink', FOCUS)}>
                                                        Unseat
                                                    </button>
                                                )}
                                                {abilities.staff && p && (
                                                    <button type="button" onClick={() => setMarking(p)} aria-label={`Attendance for ${r.name}`}
                                                        className={cx('rounded-sm px-1.5 font-mono text-[10px] uppercase tracking-[0.1em] text-dim hover:text-ink', FOCUS)}>
                                                        Mark
                                                    </button>
                                                )}
                                                {canRemove && (
                                                    <button type="button" onClick={() => { void remove(r); }} aria-label={`Take ${r.name} off`}
                                                        className={cx('grid size-7 shrink-0 place-items-center rounded-md text-dim hover:bg-ghost hover:text-risk', FOCUS)}>
                                                        <i className="fa-solid fa-xmark text-[11px]" aria-hidden="true" />
                                                    </button>
                                                )}
                                            </span>
                                        )}
                                    </li>
                                );
                            })}
                        </ul>
                        <Pager
                            page={paged.page}
                            pages={paged.pages}
                            total={paged.total}
                            noun="members"
                            nounOne="member"
                            onPage={paged.setPage}
                            size={pageSize}
                            onSize={setPageSize}
                            focusRef={headRef}
                            label="Roster pages"
                            className="mt-3"
                        />
                    </div>
                )}

                {answers && (answers.maybe.length > 0 || answers.cant.length > 0) && (
                    <div className="grid gap-3 @min-[40rem]:grid-cols-2" data-testid="roster-answers">
                        <AnswerList title="Maybe" people={answers.maybe} tone="text-warn" testId="roster-maybe" />
                        <AnswerList title="Can't" people={answers.cant} tone="text-dim" testId="roster-cant" />
                    </div>
                )}
            </div>
            {adding && <AddPeople operation={operation} onClose={() => { setAdding(false); announceDetailChanged(operation.id); }} />}
            {marking && (
                <ManageParticipantModal isOpen operationId={operation.id} participant={marking}
                    onClose={() => { setMarking(null); announceDetailChanged(operation.id); }} />
            )}
        </PlanSectionCard>
    );
}

// ── The counts ───────────────────────────────────────────────────────────────────────────────────

function Tiles({ summary, showReady, operation, canEditRoom, onNoSeat }: {
    summary: RosterSummary;
    showReady: boolean;
    operation: HydratedOperation;
    canEditRoom: boolean;
    onNoSeat?: () => void;
}) {
    const seatPct = summary.seats.total > 0 ? Math.round((summary.seats.claimed / summary.seats.total) * 100) : 0;
    const readyPct = summary.in > 0 ? Math.round((summary.ready / summary.in) * 100) : 0;
    return (
        <div className="grid grid-cols-[repeat(auto-fit,minmax(104px,1fr))] gap-2.5" data-testid="roster-tiles">
            <div className={TILE} data-testid="roster-seats">
                <MonoLabel size="xs" weight="bold" tone="faint" className="tracking-[0.14em]">Seats</MonoLabel>
                <span className="font-mono text-[20px] font-semibold leading-none tabular-nums text-ink">
                    {summary.seats.claimed}<span className="text-[13px] text-dim"> / {summary.seats.total}</span>
                </span>
                <span className="block h-1 overflow-hidden rounded-full bg-well" aria-hidden="true">
                    <span className="block h-full rounded-full bg-accent motion-safe:transition-[width] duration-300" style={{ width: `${seatPct}%` }} />
                </span>
                {onNoSeat ? (
                    <button type="button" onClick={onNoSeat} className={cx('self-start rounded-sm text-[11.5px] text-accent hover:text-accent-hover', FOCUS)}>{summary.noSeat} in without a seat</button>
                ) : (
                    <span className="text-[11.5px] text-dim">{summary.noSeat} in without a seat</span>
                )}
            </div>
            {showReady && (
                <div className={TILE} data-testid="roster-ready-count">
                    <MonoLabel size="xs" weight="bold" tone="faint" className="tracking-[0.14em]">Ready</MonoLabel>
                    <span className="font-mono text-[20px] font-semibold leading-none tabular-nums text-ink">
                        {summary.ready}<span className="text-[13px] text-dim"> / {summary.in}</span>
                    </span>
                    <span className="block h-1 overflow-hidden rounded-full bg-well" aria-hidden="true">
                        <span className="block h-full rounded-full bg-ok motion-safe:transition-[width] duration-300" style={{ width: `${readyPct}%` }} />
                    </span>
                </div>
            )}
            {canEditRoom && (
                <div className={TILE} data-op-home="room-for" data-testid="roster-room">
                    <MonoLabel size="xs" weight="bold" tone="faint" className="tracking-[0.14em]">Room for</MonoLabel>
                    <span className="font-mono text-[20px] font-semibold leading-none tabular-nums text-ink">{summary.roomFor ?? 'No limit'}</span>
                    <RoomFor operation={operation} roomFor={summary.roomFor} />
                </div>
            )}
        </div>
    );
}

/**
 * "Room for N" (v15's max participants returns): the roster's own cap. The join refuses past it; seats stay the database's. A
 * number saves on Enter or leaving it (never as it is typed), once it is a whole number from 1 to the cap; No limit lifts it at
 * once. The tile shows the number as read; the field's own line says Saving and Saved.
 */
function RoomFor({ operation, roomFor }: { operation: HydratedOperation; roomFor: number | null }) {
    const { rpcAction } = useData();
    const [open, setOpen] = useState(false);
    const [refusal, setRefusal] = useState<string | null>(null);
    const write = opFieldWrite(operation.id, rpcAction);
    const lift = async () => {
        setRefusal(null);
        try {
            await write('operation:update', { updates: { maxParticipants: null } });
            setOpen(false);
        } catch (e) {
            setRefusal(e instanceof Error ? e.message : null);
        }
    };
    return (
        <Popover
            open={open}
            onOpenChange={(o) => { setOpen(o); if (o) setRefusal(null); }}
            label="Room for"
            role="dialog"
            placement="bottom-start"
            className="w-60"
            trigger={(t) => (
                <button {...t} type="button" data-testid="room-for" aria-label="Change Room for" className={cx('inline-flex items-center gap-1.5 self-start rounded-sm text-[11.5px] text-accent hover:text-accent-hover', FOCUS)}>
                    Change
                    <i className="fa-solid fa-pen text-[9px]" aria-hidden="true" />
                </button>
            )}
        >
            <div className="flex flex-col gap-2 p-1">
                <AutoField kind="number" label="Room for" record={`${operation.id}:room`} id={`room-for-${operation.id}`} value={roomFor}
                    integer min={1} max={ROOM_FOR_MAX} placeholder="No limit"
                    send={(n) => write('operation:update', { updates: { maxParticipants: n } })} />
                {roomFor !== null && <ActionButton variant="ghost" size="sm" className="self-start" onClick={() => { void lift(); }}>No limit</ActionButton>}
                <RowRefusal words={refusal} />
            </div>
        </Popover>
    );
}

// ── A row's facts ────────────────────────────────────────────────────────────────────────────────

function RowBadges({ row, showReady, showMark, showPaid }: { row: RosterRow; showReady: boolean; showMark: boolean; showPaid: boolean }) {
    const badges: React.ReactNode[] = [];
    if (row.lead) badges.push(<Chip key="lead" tone="accent" size="sm"><i className="fa-solid fa-crown mr-1 text-[8px]" aria-hidden="true" />Lead</Chip>);
    if (row.deputy) badges.push(<Chip key="deputy" tone="info" size="sm">Deputy</Chip>);
    if (row.role) badges.push(<Chip key="role" size="sm" title="Role they'd like">{row.role}</Chip>);
    if (row.ally) badges.push(<Chip key="ally" tone="info" size="sm">{row.ally}</Chip>);
    if (showReady && row.ready) badges.push(<Chip key="ready" tone="ok" size="sm"><i className="fa-solid fa-check mr-1 text-[8px]" aria-hidden="true" />Ready</Chip>);
    if (showMark && row.mark) badges.push(<MonoLabel key="mark" size="xs" tone="faint">{row.mark}</MonoLabel>);
    if (showPaid && row.paid) badges.push(<Chip key="paid" tone="ok" size="sm" data-testid="roster-paid">Paid</Chip>);
    if (badges.length === 0) return null;
    return <span className="flex min-w-0 flex-wrap items-center gap-1.5">{badges}</span>;
}

function AnswerList({ title, people, tone, testId }: { title: string; people: Array<{ userId: number; name: string; avatarUrl?: string }>; tone: string; testId: string }) {
    return (
        <section className="rounded-[11px] border border-line bg-ground px-3.5 py-3" data-testid={testId} aria-label={title}>
            <MonoLabel as="h3" size="xs" weight="bold" tone="faint" className="tracking-[0.14em]">
                <span className={tone}>{title}</span> · {people.length}
            </MonoLabel>
            {people.length === 0 ? (
                <p className="mt-2 text-[12px] text-dim">Nobody.</p>
            ) : (
                <ul className="mt-2.5 flex flex-wrap gap-x-3 gap-y-2">
                    {people.map((p) => (
                        <li key={p.userId}><MemberChip userId={p.userId} person={{ id: p.userId, name: p.name, avatarUrl: p.avatarUrl }} density="inline" /></li>
                    ))}
                </ul>
            )}
        </section>
    );
}
