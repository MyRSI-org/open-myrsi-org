import React, { useMemo, useState, useEffect, useCallback, useRef } from 'react';
import { useNow } from '../../shared/ui/surface/useNow';
import { isDispatchTab, type DispatchTab } from '../../../lib/addressable';
import { useData } from '../../../contexts/DataContext';
import { useMembers } from '../../../contexts/MembersContext';
import { useConfig } from '../../../contexts/ConfigContext';
import { useAuth, useFormatDate } from '../../../contexts/AuthContext';
import { useRequests } from '../../../contexts/RequestsContext';
import { useNotification } from '../../../contexts/NotificationContext';
import { useNavigation, type RequestOrigin } from '../../../contexts/NavigationContext';
import { useModalActions } from '../../../contexts/useModalActions';

import { ServiceRequestStatus, type User, type HydratedServiceRequest, type DutyShiftWire, type DutyShiftState, type DutyElementWire } from '../../../types';
import { formatUserTime, type FormatPrefs } from '../../../lib/time';
import { capabilityOptions, modeAtLeast, wireShiftState } from '../../../lib/duty';
import { requestWord, windowCounts } from '../../../lib/requestStates';
import { resolveStatus, type StatusTone } from '../../../lib/statusVocabulary';
import { toChipData } from '../../../lib/memberChip';
import { urgencyTone, timeAgoShort } from './requests/requestStyles';
import { StatStrip, ActionButton, Chip, MonoLabel, StatusChip, MemberAvatar, leaseRemaining, LEASE_TICK_MS, type StatCell } from '../../shared/ui';
import { cx } from '../../shared/ui/surface/cx';
import { refusalWords } from '../../shared/ui/surface/refusalWords';
import CrewCard from '../../shared/ui/surface/CrewCard';
import MemberChip from '../../shared/ui/surface/MemberChip';
import { TabModuleHeader } from '../../shared/nav/TabModuleNav';
import { useTabModule } from '../../../hooks/useTabModule';
import EmptyNote from '../../shared/ui/surface/EmptyNote';
import ReadFailed from '../../shared/ui/surface/ReadFailed';
import MDTPanel from './dispatch/MDTPanel';
import HandleSearch from './dispatch/HandleSearch';
import SubjectStrip from './dispatch/SubjectStrip';
import BringOnControl from './dispatch/BringOnControl';
import CrewsTab from './dispatch/CrewsTab';
import ShiftsTab from './dispatch/ShiftsTab';
import { PARTNER_PRIORITY_CHIP, priorityFirst } from '../../../lib/partnerPriority';
import { dialogIntent } from '../../../lib/screenPreload';
import CommsBoard from './dispatch/CommsBoard';
import { NOT_ON_THESE_NETS, movingSentence } from './dispatch/commsBoardModel';
import { useCommsBoardActs, ASSIGN_UNDO_MS, OUTCOME_STRIPS_MAX, MEMBER_DRAG_TYPE, type NetOrder } from './dispatch/useCommsBoardActs';
import { HeldStrip, OutcomeStrips, PendingStrip } from './dispatch/BoardStrips';

/*
 * The dispatch console — three boards, one gesture. Incidents, the units on duty, and who is on
 * which net. Picking up a unit puts the console into ASSIGN mode: every incident row and every net
 * the viewer may move them to lights as a target, the other units dim, and the strip says what is
 * held. A person on a net is picked up the same way (click, or drag), for a net only. Drag still
 * works for a mouse; the click path is what makes the gesture discoverable and keyboard-reachable
 * (the Shell forbids a drag-only capability), and both stage the same thing.
 *
 * The board renders SHIFTS joined to the roster. In Availability every unit card IS an element of
 * one and nothing else is drawn. From Elements mode each card IS an element (crews first, then
 * solos, one CrewCard shape), drawn in place of the unit cards of the shifts it holds, so nobody is
 * drawn twice and no crew member can be tasked alone; picking one up stages the same thing for a
 * solo and a crew, and its drop commits `request:task_element` after the same window. A unit card is
 * left only for a live shift no element holds, and while the elements cannot be read the unit cards
 * are read, never picked up (a crew could not be told from a solo).
 *
 * The commit: a drop is PENDING for ASSIGN_UNDO_MS, painted at once, undoable, then ONE write.
 * Nothing about the window reaches the server; unmount, pagehide and a hidden tab flush it so a
 * closed tab loses nothing — the page-hide flush sends with `keepalive` so the request outlives
 * the document. The paint is a LIST (the pending drop + every in-flight write). A crew write
 * keeps painting until the refreshed data carries it, or the server refuses it; a net move
 * paints until its ANSWER, and the answer is said in the outcome strip, in its four sentences.
 *
 * The move is `comms:move { targetUserIds, roomName }` — one attributed order. It is a comms
 * manager's (comms:manage, radio:manage its alias), or a unit lead's for the members of a unit
 * they lead; the server re-checks both and authorises the net AS EACH TARGET. A net is a target
 * only for a person the viewer may move — otherwise the nets are not part of the gesture at all
 * (hidden, not disabled: no Move here, no dimming, no drop). An operation's net is never a target,
 * and nobody is offered a move of themselves.
 *
 * The board's read, the gesture, the window and the answers are useCommsBoardActs'; this view adds the incidents, the
 * units and the crew writes.
 */

export { ASSIGN_UNDO_MS, OUTCOME_STRIPS_MAX, MEMBER_DRAG_TYPE };

/**
 * How long a RESOLVED crew write may keep painting while the refreshed data has not shown it. The
 * normal end of a paint is the data (the refetch the write chained lands within a round trip);
 * this is the backstop for the server having agreed and the row still not carrying it — the
 * member was removed by another console in between, the request closed — so a paint can never
 * outlive its truth. Never reached by a refusal (cleared at once) or a shown row.
 */
export const PAINT_SETTLE_GRACE_MS = 10_000;


/** `REF-<six>`: the queue's and the detail's reading of an id. */
const shortRef = (id: string): string => (id.split('-')[1] ?? id.slice(0, 8)).toUpperCase();

/** The status word's hue as the row's left rail — a literal per tone, since Tailwind cannot see a computed class. */
const RAIL: Record<StatusTone, string> = {
    ok: 'border-l-ok',
    warn: 'border-l-warn',
    risk: 'border-l-risk',
    alert: 'border-l-alert',
    info: 'border-l-info',
    neutral: 'border-l-line-strong',
    accent: 'border-l-accent',
};

const OVER_MS = 2 * 60 * 60 * 1000; // the OVER 2H reading

/**
 * A shift row joined to the roster row it belongs to — the board renders SHIFTS. `state` is
 * the word at THIS tab's clock (`wireShiftState`), never the server's alone.
 */
interface BoardUnit {
    shift: DutyShiftWire;
    user: User;
    state: DutyShiftState;
}

/** A crew drop, held for the undo window beside a net order (useCommsBoardActs). Nothing here is sent anywhere until the flush. */
type CrewAssign =
    | { kind: 'request'; userId: number; userName: string; request: HydratedServiceRequest }
    // An element tasked (`request:task_element`): its open members painted onto the row, its callsign (a crew's) on the row.
    | { kind: 'element'; elementId: string; label: string; callsign: string | null; memberIds: number[]; request: HydratedServiceRequest };

/** A drop in the window: a crew's or a net order. */
type PendingAssign = CrewAssign | NetOrder;

const pendingMessage = (p: PendingAssign): string => p.kind === 'request'
    ? `${p.userName} assigned to ${p.request.serviceType} · REF-${shortRef(p.request.id)}`
    : p.kind === 'element'
        ? `${p.label} assigned to ${p.request.serviceType} · REF-${shortRef(p.request.id)}`
        : movingSentence(p.names, p.net.name);

/** The crews tasked on a row, by the callsign the server kept at the tasking (a board viewer's projection only). */
const taskedCallsigns = (request: HydratedServiceRequest): string[] =>
    [...new Set((request.responderElements ?? []).map((r) => r.callsign).filter((c): c is string => typeof c === 'string' && c !== ''))];

/** The row's crew words: "Rescue 1, 3 crew" where a crew was tasked, else today's "3 crew" / "No crew". */
const crewWords = (crew: number, callsigns: readonly string[]): string =>
    crew > 0 ? (callsigns.length > 0 ? `${callsigns.join(', ')}, ${crew} crew` : `${crew} crew`) : 'No crew';

/** Whether the row already carries the member — the server's crew, never the paint. */
const onCrew = (request: HydratedServiceRequest, userId: number): boolean =>
    request.assignedMembers.some((m) => m.id === userId) || (request.assignedMemberIds ?? []).includes(userId);

/**
 * An incident row: a `<button>` — not held ⇒ opens the record (it is addressable; its way back is Dispatch, dispatch-3);
 * held ⇒ crews it. The rail is the status word's hue; accent while it is a target. While a
 * unit is held, a row it is already crewed on is NOT a target: it dims, offers no CREW IT and
 * takes no drop. The crew count carries the paint (+1 per painted member not yet on the row).
 * A drag is accepted only from a unit card, never from a person on a net.
 */
const IncidentRow: React.FC<{
    request: HydratedServiceRequest;
    now: number;
    icon: string;
    holding: boolean;
    target: boolean;
    paintedCrew: number;
    /** The crews on the row by callsign (the server's, then a painted tasking's); empty in Availability. */
    callsigns: readonly string[];
    dropAllowed: boolean;
    onClick: () => void;
    onDrop: (e: React.DragEvent) => void;
}> = ({ request, now, icon, holding, target, paintedCrew, callsigns, dropAllowed, onClick, onDrop }) => {
    const word = requestWord(request);
    const tone = resolveStatus(word).tone;
    const crew = request.assignedMembers.length + paintedCrew;
    const over = now - new Date(request.createdAt).getTime() > OVER_MS;
    const blocked = holding && !target;
    return (
        <button
            type="button"
            data-testid="incident-row"
            aria-disabled={blocked || undefined}
            onClick={onClick}
            // Refusing dragover is what makes the browser show the drop as not allowed.
            onDragOver={(e) => { if (dropAllowed) e.preventDefault(); }}
            onDrop={onDrop}
            className={cx(
                // A narrow column (Dispatch at 1024, beside a 330 px board) wraps the status under the name rather than squeeze it.
                'w-full text-left flex flex-wrap items-center gap-x-3 gap-y-2 px-4 py-3 min-h-[70px] border-b border-line-2 border-l-2 transition-[background-color,border-color,opacity] hover:bg-panel-2',
                holding && target ? 'border-l-accent bg-accent-soft/40' : RAIL[tone],
                blocked && 'opacity-45',
            )}
        >
            <span className="flex-1 min-w-[9rem]">
                <span className="flex items-center gap-2 min-w-0">
                    <i className={cx('fa-solid text-[12px] text-accent w-[14px] text-center shrink-0', icon)} aria-hidden="true" />
                    <span className="text-[13px] font-semibold text-ink truncate">{request.serviceType}</span>
                    <Chip size="sm" tone={urgencyTone(request.urgency)} className="shrink-0">{request.urgency}</Chip>
                    {request.partnerPriority && <Chip size="sm" tone="accent" className="shrink-0" data-partner-priority="">{PARTNER_PRIORITY_CHIP}</Chip>}
                </span>
                <span className="flex items-center gap-2 mt-2 min-w-0">
                    <MonoLabel size="xs" tone="dim" className="shrink-0">REF-{shortRef(request.id)}</MonoLabel>
                    <span className="text-trace" aria-hidden="true">·</span>
                    <span className="text-[11px] text-mute truncate">{request.location}</span>
                </span>
            </span>
            <span className="ml-auto flex flex-col items-end gap-2 shrink-0">
                <StatusChip word={word} size="sm" dot />
                <span className="flex items-center gap-1.5">
                    <MonoLabel size="xs" tone="faint" data-testid="incident-crew">{crewWords(crew, callsigns)}</MonoLabel>
                    <MonoLabel size="xs" tone={over ? 'warn' : 'faint'}>{timeAgoShort(request.createdAt, now)}</MonoLabel>
                </span>
            </span>
            {holding && target && <Chip size="sm" tone="solid" className="shrink-0" data-testid="crew-it">Crew it</Chip>}
        </button>
    );
};

/**
 * A live unit: a `<button aria-pressed>` — click holds it (or releases it), drag still works. `comms` is the net a painted
 * move puts them on, else the net LiveKit has them on, or null ("Not on these nets", neutral, true on any board and silent
 * about a net the viewer cannot see) — undefined whenever nothing may be claimed: no LIVE reading (unavailable, not in
 * yet, or gone stale), or a room in it whose list went unread. `task` is the request the unit is on, or the one a pending
 * drop painted. Below 15 rem of card (Dispatch's middle column at 1024, beside a 330 px board) the facts wrap under the
 * name rather than squeeze it. `pickable` false (Elements mode while the elements cannot be read) draws the same facts as
 * a plain card: no button, no drag, no grip (hidden, never greyed).
 */
const UnitCard: React.FC<{
    unit: BoardUnit;
    now: number;
    task?: HydratedServiceRequest;
    comms?: string | null;
    held: boolean;
    dimmed: boolean;
    onGrab: () => void;
    onDragStart: (e: React.DragEvent, userId: number) => void;
    onDragEnd: () => void;
    pickable?: boolean;
}> = ({ unit, now, task, comms, held, dimmed, onGrab, onDragStart, onDragEnd, pickable = true }) => {
    const { user, shift, state } = unit;
    const body = (
        <span className="flex flex-wrap items-center gap-x-3 gap-y-2">
            {/* The card is the button (or a plain card): the chip carries no link and no peek; a live shift outranks an away line. */}
            <MemberChip
                userId={user.id}
                person={toChipData(user)}
                density="row"
                link="none"
                peek={false}
                away={false}
                shift={shift}
                now={now}
                className="min-w-[8rem] flex-1"
                meta={(
                    <span className="mt-1 flex min-w-0 items-center gap-2">
                        {task && <MonoLabel size="xs" tone="accent" className="shrink-0" data-testid="unit-task">DST-{shortRef(task.id)}</MonoLabel>}
                        {shift.capability && <MonoLabel size="xs" tone="mute" className="truncate">{shift.capability}</MonoLabel>}
                        {!task && !shift.capability && <MonoLabel size="xs" tone="faint">No task</MonoLabel>}
                    </span>
                )}
            />
            <span className="ml-auto flex items-center gap-2">
                <span className="flex flex-col items-end gap-1">
                    <span className="flex items-center gap-2">
                        {/* The heartbeat bucket: a mono word, never a chip; the server sends it only to dispatch-class viewers. */}
                        {shift.presence === 'quiet' && <MonoLabel size="xs" tone="warn" role="status">QUIET</MonoLabel>}
                        <StatusChip word={state === 'tasked' ? 'Tasked' : 'Available'} dot size="sm" />
                    </span>
                    <MonoLabel size="xs" tone="mute">{leaseRemaining(shift.endsAt, now)} left</MonoLabel>
                    {comms !== undefined && (
                        <Chip size="sm" tone={comms ? 'ok' : 'neutral'} className="max-w-[9rem] truncate" data-testid="unit-comms">{comms ?? NOT_ON_THESE_NETS}</Chip>
                    )}
                </span>
                {pickable && <i className="fa-solid fa-grip-vertical text-[11px] text-trace shrink-0" aria-hidden="true" />}
            </span>
        </span>
    );
    if (!pickable) {
        return (
            <div className="@container w-full rounded-[10px] border border-line bg-panel px-[13px] py-[11px]" data-testid="unit-card" data-shift-state={state}>
                {body}
            </div>
        );
    }
    return (
        <button
            type="button"
            draggable
            onDragStart={(e) => onDragStart(e, user.id)}
            onDragEnd={onDragEnd}
            onClick={onGrab}
            aria-pressed={held}
            className={cx(
                '@container w-full text-left rounded-[10px] border px-[13px] py-[11px] cursor-grab active:cursor-grabbing transition-[border-color,background-color,opacity,transform] duration-200',
                held ? 'border-accent-line bg-accent-soft translate-x-1' : 'border-line bg-panel hover:border-line-strong',
                dimmed && 'opacity-45',
            )}
            data-testid="unit-card"
            data-shift-state={state}
        >
            {body}
        </button>
    );
};

/**
 * A lapsed unit: the clock ended the shift and nobody decided. Dispatch sees why, but the
 * member is NOT on duty — so the card is not a button, not draggable, and holds no grab or
 * drag handler (duty offers, never takes; this session only shows the reason).
 */
const LapsedUnitCard: React.FC<{ unit: BoardUnit; prefs: FormatPrefs }> = ({ unit, prefs }) => {
    const { user, shift, state } = unit;
    return (
        <div
            className="flex items-center gap-3 rounded-[10px] border border-line bg-panel px-[13px] py-[11px] opacity-80"
            data-testid="lapsed-unit-card"
            data-shift-state={state}
        >
            {/* Not on duty: the chip with the clock's lapsed pip, no link and no peek (the card is the reason, not a way in). */}
            <MemberChip
                userId={user.id}
                person={toChipData(user)}
                density="row"
                link="none"
                peek={false}
                away={false}
                shift={shift}
                className="flex-1"
                meta={shift.capability ? <MonoLabel size="xs" tone="mute" className="mt-1 truncate">{shift.capability}</MonoLabel> : null}
            />
            <span className="flex flex-col items-end gap-1 shrink-0">
                <StatusChip word="Lapsed" dot size="sm" />
                {/* The clock ended it at endsAt either way. */}
                <MonoLabel size="xs" tone="mute">ended {formatUserTime(shift.endedAt ?? shift.endsAt, prefs)}</MonoLabel>
            </span>
        </div>
    );
};

/**
 * An element as the console draws it, resolved from the board. A solo is its member (the roster's chip), Alone, the
 * shift's capability and its hull or No hull; a crew its callsign, its count, its hull and its net in the words the
 * board projected for this viewer. `taskedOn` is where it is tasked.
 */
interface ElementView {
    element: DutyElementWire;
    /** The members' ids, through their shifts on the board. */
    memberIds: number[];
    /** The words a strip and a paint use: a crew's callsign, a solo's member's name. */
    label: string;
    soloUser: User | null;
    capability: string | null;
    hull: string | null | undefined;
    taskedOn: HydratedServiceRequest | undefined;
}

/**
 * An element card: the kit's CrewCard (one shape for a solo and a crew), a `<button aria-pressed>` the way a unit card
 * is: click holds it (or releases it), drag still works, both stage the same tasking. Drawn plain (no button, no drag)
 * for a viewer who may not task (`request:manage_responders`): hidden, never greyed.
 */
const ElementCard: React.FC<{
    view: ElementView;
    painted: HydratedServiceRequest | undefined;
    pickable: boolean;
    held: boolean;
    dimmed: boolean;
    onGrab: () => void;
    onDragStart: (e: React.DragEvent, elementId: string) => void;
    onDragEnd: () => void;
}> = ({ view, painted, pickable, held, dimmed, onGrab, onDragStart, onDragEnd }) => {
    const { element } = view;
    const tasked = painted ?? view.taskedOn;
    const card = (
        <CrewCard
            kind={element.kind}
            name={view.soloUser !== null
                ? <MemberChip userId={view.soloUser.id} person={toChipData(view.soloUser)} density="inline" link="none" peek={false} />
                : view.label}
            crewCount={element.kind === 'crew' ? element.members.length : undefined}
            capability={element.kind === 'solo' ? view.capability : undefined}
            hull={view.hull}
            net={element.kind === 'crew' ? (element.net?.name ?? null) : undefined}
            state={painted || element.state === 'tasked' ? 'tasked' : 'free'}
            taskedOn={tasked ? `REF-${shortRef(tasked.id)}` : null}
            className={held ? 'ring-1 ring-accent-line' : undefined}
        />
    );
    if (!pickable) return <div data-testid="element-card" data-element-id={element.id}>{card}</div>;
    return (
        <button
            type="button"
            draggable
            onDragStart={(e) => onDragStart(e, element.id)}
            onDragEnd={onDragEnd}
            onClick={onGrab}
            aria-pressed={held}
            data-testid="element-card"
            data-element-id={element.id}
            className={cx(
                'block w-full text-left rounded-[10px] cursor-grab active:cursor-grabbing transition-[opacity,transform] duration-200',
                'outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-line',
                held && 'translate-x-1',
                dimmed && 'opacity-45',
            )}
        >
            {card}
        </button>
    );
};

/**
 * dispatch-8: the Clear beside a live card, its member's (a unit's, or a solo element's one member). Its place is kept empty
 * on the viewer's own card, on a crew card and during a hold, so every card keeps one width and a grab never remounts one.
 * Focusable while it runs (aria-disabled, not disabled), so the focus is not dropped mid-clear.
 */
const ClearBeside: React.FC<{
    member: User | null;
    holding: boolean;
    viewerId: number | undefined;
    clearingIds: ReadonlySet<number>;
    onClear: (member: User, button: HTMLElement) => void;
}> = ({ member, holding, viewerId, clearingIds, onClear }) => {
    if (holding || member === null || member.id === viewerId) return <span aria-hidden="true" className="w-8 shrink-0" />;
    const clearing = clearingIds.has(member.id);
    return (
        <button
            type="button"
            onClick={(e) => onClear(member, e.currentTarget)}
            aria-disabled={clearing || undefined}
            aria-busy={clearing || undefined}
            title="Clear duty"
            aria-label={`Clear duty for ${member.name}`}
            data-testid="unit-clear"
            className="inline-flex w-8 shrink-0 items-center justify-center rounded-md text-warn transition-colors hover:bg-warn/10 aria-disabled:cursor-wait aria-disabled:opacity-60 outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-line"
        >
            <i aria-hidden="true" className={cx('fa-solid', clearing ? 'fa-circle-notch animate-spin' : 'fa-user-clock')} />
        </button>
    );
};

/** The hull's words for the card: absent (not this viewer's to see), null (No hull), else its name or its model's. */
const hullWords = (hull: DutyElementWire['hull']): string | null | undefined => {
    if (hull === undefined) return undefined;
    if (hull === null) return null;
    const h = hull.hull;
    return h ? (h.name ?? h.ship?.name ?? undefined) : undefined;
};

/** dispatch-3: a record opened from an incident row goes back to Dispatch (the CAD, where the rows are). */
const DISPATCH_ORIGIN: RequestOrigin = { label: 'Dispatch' };

/** A harness with no address keeps the tab in the view alone. */
const keepTabHere = (): void => undefined;

const DispatchCenterView: React.FC = () => {
    const { hydratedServiceRequests, refreshRequests } = useData();
    const { allUsers, dutyMode, onDutyCount, dutyUnknown, refreshDuty, shifts, elements = [], elementsUnknown = false, elementsWithheld = false, clientRoleId, specializationTags } = useMembers();
    const { serviceTypes } = useConfig();
    const { hasPermission, currentUser, bringOnDuty, clearDuty } = useAuth();
    const fmt = useFormatDate();
    // dispatch-5: the window's provenance and the server's head counts, read as the queue and Home read them.
    const { addResponder, taskElement, requestsMeta = null, requestCounts = null, requestCountsBehind = false, watchRequestCounts } = useRequests();
    const { addToast, confirm } = useNotification();
    // The tab is a place, so it lives in the address (lib/addressable.ts: `tab=mdt`); a switch is a history step. A test
    // harness may hold no address (the defaults keep the tab here alone).
    const { viewRequestDetails, openRequests, dispatchTab = null, switchDispatchTab = keepTabHere } = useNavigation();
    const { setIsCreateModalOpen, setIsAdHocModalOpen } = useModalActions();

    const addressed: DispatchTab = dispatchTab ?? 'cad';
    const [shownTab, setShownTab] = useState<DispatchTab>(addressed);
    // Back, Forward or a followed link names another tab while the view is open: the view follows the address.
    const [lastAddressed, setLastAddressed] = useState<DispatchTab>(addressed);
    if (addressed !== lastAddressed) {
        setLastAddressed(addressed);
        setShownTab(addressed);
    }
    const setTab = useCallback((next: DispatchTab) => {
        setShownTab(next);
        switchDispatchTab(next === 'cad' ? null : next);
    }, [switchDispatchTab]);
    // The Client ROLE ID test the elements and the desk's acts read (a role id not known yet: treated as a Client).
    const isClientViewer = typeof clientRoleId !== 'number' || currentUser?.roleId === clientRoleId;
    // The sections on the view's own gate (lib/moduleNav.ts DISPATCH_NAV).
    const { sections: dispatchSections, here: dispatchHere } = useTabModule('dispatch', shownTab, 'cad', {
        mode: dutyMode, elementsWithheld, offClientRole: !isClientViewer,
    });
    // A tab this viewer may not open (an address to Crews or Shifts out of its mode or permission) is drawn as the CAD; the
    // address keeps it, so a deep link read before the board lands opens once it does.
    const openKey = dispatchHere?.page.key;
    const tab: DispatchTab = isDispatchTab(openKey) ? openKey : shownTab === 'mdt' ? 'mdt' : 'cad';
    const [mdtQuery, setMdtQuery] = useState('');
    const [mdtTarget, setMdtTarget] = useState<string | null>(null);
    // Wall-clock tick driving the time-relative readings (OVER 2H, each row's age, each card's
    // time left). Reading Date.now() directly in render is impure; sourcing it from state
    // (refreshed on a timer) keeps them live without freezing at mount. The kit's lease tick
    // (30 s) so a card and the header's own Lease never disagree by more than one tick.
    const now = useNow(LEASE_TICK_MS);

    const runMdt = useCallback((handle: string) => {
        const h = handle.trim();
        if (!h) return;
        setMdtQuery(h);
        setMdtTarget(h);
        setTab('mdt');
    }, [setTab]);

    // O(1) user lookup: LiveKit identities are member ids as strings.
    const usersById = useMemo(() => {
        const map = new Map<string, User>();
        for (const u of allUsers) map.set(String(u.id), u);
        return map;
    }, [allUsers]);

    // The SERVICE glyph is the org's own icon for the type (the queue and the detail use the same lookup).
    const serviceIcons = useMemo(() => new Map(serviceTypes.map((t) => [t.name, t.icon])), [serviceTypes]);

    // Precompute userId → activeRequest so the unit list doesn't re-scan
    // every request × every member on each render.
    const activeRequestByUserId = useMemo(() => {
        const map = new Map<number, HydratedServiceRequest>();
        for (const r of hydratedServiceRequests) {
            if (r.status !== ServiceRequestStatus.Accepted && r.status !== ServiceRequestStatus.InProgress) continue;
            for (const m of r.assignedMembers) {
                if (!map.has(m.id)) map.set(m.id, r);
            }
        }
        return map;
    }, [hydratedServiceRequests]);

    // -- DATA FILTERING --
    const activeRequests = useMemo(() =>
        hydratedServiceRequests.filter(r =>
            [ServiceRequestStatus.Submitted, ServiceRequestStatus.Triaged, ServiceRequestStatus.Accepted, ServiceRequestStatus.InProgress].includes(r.status)
        ).sort(priorityFirst((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())),
        [hydratedServiceRequests]);

    // The board renders SHIFTS, not the dual-written flag: a flag cannot say lapsed, and a
    // lapsed member would simply vanish — the opposite of "Dispatch sees why". A shift whose
    // member is not on the roster the viewer holds has no name to draw; it is dropped rather
    // than drawn as a blank. Mode off ⇒ nothing is on duty. The word is read at THIS tab's
    // clock; a row the server sent as available whose `endsAt` has since passed goes to the
    // lapsed group.
    const shiftsOn = dutyMode !== 'off';
    const boardUnits = useMemo(() => {
        const live: BoardUnit[] = [];
        const lapsed: BoardUnit[] = [];
        if (!shiftsOn) return { live, lapsed };
        for (const shift of shifts) {
            const user = usersById.get(String(shift.userId));
            if (!user) continue;
            const state = wireShiftState(shift, now);
            if (state === 'lapsed') lapsed.push({ shift, user, state });
            else live.push({ shift, user, state });
        }
        return { live, lapsed };
    }, [shifts, usersById, shiftsOn, now]);
    const onDutyUnits = boardUnits.live;
    const lapsedUnits = boardUnits.lapsed;

    // -- THE ELEMENTS (Elements mode and above, 10b) -- Drawn for a dispatch-class viewer (request:dispatch) who is not on
    // the Client ROLE ID (a role id not known yet draws none), and only what the board sent this viewer (withheld:
    // none; unknown: said in words, never "no crews"). Availability draws nothing here, so its unit cards stay exactly
    // as they were.
    const showElements = modeAtLeast(dutyMode, 'elements') && hasPermission('request:dispatch') && !isClientViewer && !elementsWithheld;
    // The tasking is request:task_element's (request:manage_responders): without it the cards are read, never picked up.
    const canTask = showElements && hasPermission('request:manage_responders');
    // The active request each element is tasked on (the server's element id on a responder row).
    const requestByElement = useMemo(() => {
        const out = new Map<string, HydratedServiceRequest>();
        for (const r of hydratedServiceRequests) {
            if (r.status !== ServiceRequestStatus.Accepted && r.status !== ServiceRequestStatus.InProgress) continue;
            for (const re of r.responderElements ?? []) if (!out.has(re.elementId)) out.set(re.elementId, r);
        }
        return out;
    }, [hydratedServiceRequests]);
    // The Crews tab says where a crew is tasked in the card's words.
    const taskedOnByElement = useMemo(
        () => new Map([...requestByElement].map(([id, r]) => [id, `REF-${shortRef(r.id)}`] as const)),
        [requestByElement],
    );
    const elementViews = useMemo<ElementView[]>(() => {
        if (!showElements || elementsUnknown) return [];
        const shiftById = new Map(shifts.map((s) => [s.id, s]));
        const views: ElementView[] = [];
        for (const element of elements) {
            const memberShifts = element.members
                .map((m) => shiftById.get(m.shiftId))
                .filter((s): s is DutyShiftWire => s !== undefined && wireShiftState(s, now) !== 'lapsed');
            if (element.kind === 'solo') {
                // A solo is its member: one the roster carries and whose shift this tab's clock still runs, else not drawn.
                const shift = memberShifts[0];
                const user = shift ? usersById.get(String(shift.userId)) : undefined;
                if (!shift || !user) continue;
                views.push({
                    element, memberIds: [user.id], label: user.name, soloUser: user,
                    capability: element.capability ?? shift.capability, hull: hullWords(element.hull),
                    taskedOn: requestByElement.get(element.id) ?? activeRequestByUserId.get(user.id),
                });
                continue;
            }
            if (!element.callsign) continue;
            views.push({
                element, memberIds: memberShifts.map((s) => s.userId), label: element.callsign, soloUser: null,
                capability: element.capability, hull: hullWords(element.hull), taskedOn: requestByElement.get(element.id),
            });
        }
        return views;
    }, [showElements, elementsUnknown, elements, shifts, requestByElement, usersById, activeRequestByUserId, now]);
    const elementViewById = useMemo(() => new Map(elementViews.map((v) => [v.element.id, v])), [elementViews]);
    // From Elements mode each card IS an element (plan row 6): a live shift an element holds is drawn only through it, so a
    // crew member is never a second card whose pick-up (request:add_responder, no element) would task them away from their
    // crew. A unit card is left for a live shift no element holds; while the elements cannot be read (unknown, withheld, the
    // Client role not placed) the unit cards are read, never picked up: a crew could not be told from a solo.
    const elementsMode = shiftsOn && modeAtLeast(dutyMode, 'elements');
    const elementsKnown = showElements && !elementsUnknown;
    const unitCards = useMemo(() => {
        if (!elementsMode || !elementsKnown) return onDutyUnits;
        const inElement = new Set(elements.flatMap((e) => e.members.map((m) => m.shiftId)));
        return onDutyUnits.filter((u) => !inElement.has(u.shift.id));
    }, [elementsMode, elementsKnown, elements, onDutyUnits]);
    const unitsPickable = !elementsMode || elementsKnown;
    const pickableUnitIds = useMemo(
        () => new Set(unitsPickable ? unitCards.map((u) => u.user.id) : []),
        [unitsPickable, unitCards],
    );

    // -- The desk starts a shift for a member who is not on one -- request:dispatch off the Client ROLE ID (a role id not known
    // yet; none), the mode on. Offered for a roster member who is not the viewer, not on the Client role, not departed and on
    // no live shift; the server refuses the rest in words. The dialog (BringOnControl) is the kit MemberPicker: one press per
    // member, the dialog open for the next.
    const canBringOn = shiftsOn && hasPermission('request:dispatch') && !isClientViewer;
    const capabilities = useMemo(() => capabilityOptions(serviceTypes, specializationTags), [serviceTypes, specializationTags]);
    // Never offered: the viewer, a Client by role id, a departed member (the picker's directory already leaves Clients out).
    const bringOnExcluded = useMemo(() => {
        const out = new Set<number>();
        if (!canBringOn) return out;
        if (currentUser) out.add(currentUser.id);
        for (const u of allUsers) if (u.roleId === clientRoleId || u.departedAt) out.add(u.id);
        return out;
    }, [canBringOn, allUsers, currentUser, clientRoleId]);
    // The control shows only while somebody is left to bring on (a member off the excluded set on no live shift).
    const anyToBringOn = useMemo(() => {
        if (!canBringOn) return false;
        const live = new Set(onDutyUnits.map((u) => u.user.id));
        return allUsers.some((u) => !bringOnExcluded.has(u.id) && !live.has(u.id));
    }, [canBringOn, onDutyUnits, allUsers, bringOnExcluded]);
    const bringOn = useCallback(async (userId: number, capability: string | null): Promise<string | null> => {
        try {
            // Settled when the board has landed, so the member is already in the dialog's on-duty list.
            await (await bringOnDuty(userId, capability))?.board;
            return null;
        } catch (err: unknown) {
            // The server's refusal is the reason (away today, already on duty, not a live member): said on the row.
            return refusalWords(err, "They weren't brought on. Try again.");
        }
    }, [bringOnDuty]);
    // An answer that lands after the dialog has closed has no row to be said on: the page says it, in the server's words.
    const bringOnRefusedAfterClose = useCallback((userId: number, words: string) => {
        const name = usersById.get(String(userId))?.name ?? 'The member';
        addToast(`${name} was not brought on`, null, '', { variant: 'error', description: words });
    }, [usersById, addToast]);

    // -- dispatch-8: CLEAR a live unit from the console -- The roster's clear in the same words: offered beside each live unit
    // card and each solo element card (its one member; never inside the card's button) for a request:dispatch holder off the
    // Client ROLE ID with the mode on, never on the viewer's own card; confirmed first, the member told by the server, a
    // refusal said in the server's words. Each member's clear runs on its own, so a second Clear pressed while another runs
    // asks and clears too.
    const canClearDuty = canBringOn;
    const [clearingIds, setClearingIds] = useState<ReadonlySet<number>>(() => new Set());
    const clearingRef = useRef<Set<number>>(new Set());
    // A clear that lands takes its card, and the focused Clear with it: the Clear now in its place (the next card's, else the
    // last) takes the focus, else Bring on, so a keyboard dispatcher keeps their place. Only while the focus is on the page.
    const unitsColumnRef = useRef<HTMLElement>(null);
    const clearFocusRef = useRef<{ userId: number; index: number } | null>(null);
    const focusAfterClear = useCallback((index: number) => {
        const column = unitsColumnRef.current;
        if (!column || (document.activeElement !== null && document.activeElement !== document.body)) return;
        const clears = Array.from(column.querySelectorAll<HTMLElement>('[data-testid="unit-clear"]'));
        (clears[Math.min(index, clears.length - 1)] ?? column.querySelector<HTMLElement>('[data-testid="bring-on"]'))?.focus();
    }, []);
    // Bring on closed with nobody left took its button: the focus goes to the column's heading, the cards next in order.
    const focusUnitsHeading = useCallback(() => {
        unitsColumnRef.current?.querySelector<HTMLElement>('[data-testid="units-heading"]')?.focus();
    }, []);
    const clearUnit = useCallback(async (member: User, button: HTMLElement) => {
        if (clearingRef.current.has(member.id)) return;
        const ok = await confirm({
            title: 'Clear their duty?',
            message: `${member.name} will be taken off duty and told.`,
            confirmText: 'Clear duty',
        });
        if (!ok || clearingRef.current.has(member.id)) return;
        const index = Array.from(unitsColumnRef.current?.querySelectorAll('[data-testid="unit-clear"]') ?? []).indexOf(button);
        clearingRef.current.add(member.id);
        setClearingIds(new Set(clearingRef.current));
        try {
            await (await clearDuty(member.id))?.board;
            // The card may have left already (the board landed and drew); else the move waits for it to leave.
            if (index >= 0) {
                if (button.isConnected) clearFocusRef.current = { userId: member.id, index };
                else focusAfterClear(index);
            }
        } catch (e: unknown) {
            addToast('Duty was not cleared', null, '', { variant: 'error', description: refusalWords(e, 'Try again.') });
        } finally {
            clearingRef.current.delete(member.id);
            setClearingIds(new Set(clearingRef.current));
        }
    }, [confirm, clearDuty, addToast, focusAfterClear]);
    useEffect(() => {
        const cleared = clearFocusRef.current;
        if (cleared === null || unitCards.some((u) => u.user.id === cleared.userId)
            || elementViews.some((v) => v.soloUser?.id === cleared.userId)) return;
        clearFocusRef.current = null;
        focusAfterClear(cleared.index);
    }, [unitCards, elementViews, focusAfterClear]);

    // The four readings. ON DUTY is THE one reading: the server's count, never a filter over the roster; mode off is a dash,
    // not a zero. The request readings go through windowCounts, the rule the queue and Home read: the rows count while the
    // window holds the viewer's whole scope; over a cut window the server's head counts stand in (Incoming is needs triage and
    // queued, Active accepted and en route), unless a request signal has come since they were read; where nothing vouches, the
    // rows held are a floor ("3+") or a dot with words, never a bare figure. Over 2h has no server count: it is the rows' own
    // figure only over a whole window.
    const reading = useMemo(() => {
        const wc = windowCounts(hydratedServiceRequests, now, requestsMeta, requestCounts);
        const vouched = wc.whole ? wc.counts : requestCountsBehind ? null : wc.counts;
        const overdueCutoff = now - OVER_MS;
        const overdue = hydratedServiceRequests.filter((r) =>
            (r.status === ServiceRequestStatus.InProgress || r.status === ServiceRequestStatus.Accepted) && new Date(r.createdAt).getTime() < overdueCutoff).length;
        return { whole: wc.whole, held: wc.rows, vouched, overdue };
    }, [hydratedServiceRequests, now, requestsMeta, requestCounts, requestCountsBehind]);
    // While a count stands over a cut window, a request signal reads the list again (the queue's and Home's watch).
    useEffect(() => watchRequestCounts?.(), [watchRequestCounts]);
    const notAllRead = requestsMeta === null ? ' · not read' : ' · not all read';
    /** A request reading: the vouched figure, else the rows held as a floor, else a dot with words. */
    const figure = useCallback((key: string, label: string, vouched: number | null, floor: number, tone: (n: number) => StatCell['tone']): StatCell =>
        vouched !== null
            ? { key, label, value: vouched, tone: tone(vouched) }
            : floor > 0
                ? { key, label, value: `${floor}+`, tone: tone(floor) }
                : { key, label: `${label}${notAllRead}`, value: '·', tone: 'ink' }, [notAllRead]);

    const cells = useMemo<StatCell[]>(() => {
        const { held, vouched, overdue, whole } = reading;
        return [
            figure('incoming', 'Incoming', vouched ? vouched.needs_triage + vouched.queued : null, held.needs_triage + held.queued, (n) => (n > 0 ? 'risk' : 'ink')),
            figure('active', 'Active', vouched ? vouched.accepted + vouched.en_route : null, held.accepted + held.en_route, () => 'accent'),
            shiftsOn && dutyUnknown
                ? { key: 'on_duty', label: 'On duty · not read', value: '·', tone: 'ink' }
                : { key: 'on_duty', label: 'On duty', value: shiftsOn ? onDutyCount : '·', tone: shiftsOn ? 'ok' : 'ink' },
            figure('over_2h', 'Over 2h', whole ? overdue : null, overdue, (n) => (n > 0 ? 'warn' : 'ink')),
        ];
    }, [reading, figure, shiftsOn, dutyUnknown, onDutyCount]);
    // The Incidents column: the open figure the server vouches for, and how many of them the window does not hold.
    const openVouched = reading.vouched?.open ?? null;
    const olderOpen = openVouched !== null ? Math.max(openVouched - activeRequests.length, 0) : null;
    const windowCut = requestsMeta?.saturated === true;

    const canViewIntel = hasPermission('intel:view') || hasPermission('intel:create');

    // -- THE GESTURE, THE WINDOW AND THE BOARD (useCommsBoardActs: the comms board's read and acts, OPERATE › Comms' too) --
    // comms:board is Dispatch's own gate: every viewer of this console reads it, scoped by the server to the nets they can hear
    // (a comms manager: every net). Only while the board is on screen (the CAD tab). A unit card is picked up only while it can
    // be (a lapsed shift or an element's member is released); an element while the board draws it. The crew writes share the
    // board's one window: ONE pending at a time, a second drop flushes the first.
    const requestsById = useMemo(() => new Map(hydratedServiceRequests.map((r) => [r.id, r])), [hydratedServiceRequests]);
    const graceTimersRef = useRef<Set<ReturnType<typeof setTimeout>>>(new Set());
    // The grace timers go with the view (their paint is gone with it).
    useEffect(() => {
        const graceTimers = graceTimersRef.current;
        return () => {
            for (const t of graceTimers) clearTimeout(t);
            graceTimers.clear();
        };
    }, []);
    const sendCrew = useCallback((rec: CrewAssign, keepalive: boolean, done: () => void) => {
        const write = rec.kind === 'element'
            ? (keepalive ? taskElement(rec.request.id, rec.elementId, { keepalive: true }) : taskElement(rec.request.id, rec.elementId))
            : keepalive ? addResponder(rec.request.id, rec.userId, { keepalive: true }) : addResponder(rec.request.id, rec.userId);
        void write
            .then(() => {
                // The server agreed; the data normally clears the paint within the round trip. The
                // grace is the backstop for a row that never shows it (see PAINT_SETTLE_GRACE_MS).
                const t = setTimeout(() => {
                    graceTimersRef.current.delete(t);
                    done();
                }, PAINT_SETTLE_GRACE_MS);
                graceTimersRef.current.add(t);
            })
            .catch((err: unknown) => {
                // A refusal is a failure the operator must read: a risk toast never auto-dismisses.
                addToast('The crew was not assigned', null, '', { variant: 'error', description: err instanceof Error ? err.message : 'Try again.' });
                done();
            });
    }, [addResponder, taskElement, addToast]);
    /** A crew write the data now carries: an element's when the row carries every member it painted (one of none never shows). */
    const shownInData = (rec: CrewAssign): boolean => {
        const row = requestsById.get(rec.request.id);
        if (row === undefined) return false;
        return rec.kind === 'request' ? onCrew(row, rec.userId) : rec.memberIds.length > 0 && rec.memberIds.every((id) => onCrew(row, id));
    };
    const acts = useCommsBoardActs<CrewAssign>({
        enabled: tab === 'cad',
        usersById,
        unitOf: (userId) => unitCards.find((u) => u.user.id === userId && pickableUnitIds.has(u.user.id))?.user ?? null,
        elementDrawn: (elementId) => elementViewById.has(elementId),
        sendOther: sendCrew,
        settled: shownInData,
    });
    const { held, heldUser, heldMovable, release, grab, grabElement, dragged, isMemberDrag, endDrag, pending, paints, stage, undo, outcomes, dismissOutcome } = acts;
    // A held element (a solo or a crew), while the board still draws it.
    const heldElement: ElementView | null = held?.source === 'element' ? (elementViewById.get(held.elementId) ?? null) : null;
    const holding = heldUser !== null || heldElement !== null;
    // dispatch-8: what every Clear beside a card reads (ClearBeside).
    const clearProps = {
        holding,
        viewerId: currentUser?.id,
        clearingIds,
        onClear: (member: User, button: HTMLElement) => { void clearUnit(member, button); },
    };

    // -- THE CREW PAINTS: the window's paint list (useCommsBoardActs), read for the incidents and the units --
    // A lookup takes the NEWEST paint for a member; a row counts every painted member not yet on it. A crew paint ends when
    // the refreshed row carries the member.
    const latestCrewPaint = (userId: number): CrewAssign | undefined => {
        for (let i = paints.length - 1; i >= 0; i -= 1) {
            const p = paints[i];
            if (p.kind === 'request' && p.userId === userId) return p;
            if (p.kind === 'element' && p.memberIds.includes(userId)) return p;
        }
        return undefined;
    };
    /** The request an element's newest paint tasks it on. */
    const latestElementPaint = (elementId: string): HydratedServiceRequest | undefined => {
        for (let i = paints.length - 1; i >= 0; i -= 1) {
            const p = paints[i];
            if (p.kind === 'element' && p.elementId === elementId) return p.request;
        }
        return undefined;
    };
    /** The members painted onto this row who are not on its crew yet — the +N the row shows. */
    const paintedCrewOn = (request: HydratedServiceRequest): number => {
        const ids = new Set<number>();
        for (const p of paints) {
            if (p.kind === 'request' && p.request.id === request.id && !onCrew(request, p.userId)) ids.add(p.userId);
            if (p.kind === 'element' && p.request.id === request.id) for (const id of p.memberIds) if (!onCrew(request, id)) ids.add(id);
        }
        return ids.size;
    };
    /**
     * The crews on the row by callsign: the server's (`responderElements`), then a crew painted onto it. From Elements mode
     * only: below it a row keeps the plain count, whatever callsign a crew tasked before the mode came down left.
     */
    const callsignsOn = (request: HydratedServiceRequest): string[] => {
        if (!elementsMode) return [];
        const names = taskedCallsigns(request);
        for (const p of paints) {
            if (p.kind === 'element' && p.request.id === request.id && p.callsign && !names.includes(p.callsign)) names.push(p.callsign);
        }
        return names;
    };

    /** The member is on this row already — by the server's crew or by a paint that says so. */
    const alreadyOnRequest = (userId: number, request: HydratedServiceRequest): boolean =>
        onCrew(request, userId) || paints.some((p) =>
            (p.kind === 'request' && p.request.id === request.id && p.userId === userId)
            || (p.kind === 'element' && p.request.id === request.id && p.memberIds.includes(userId)));
    /** The element is on this row already: tasked there (the server's element id), every member on it, or painted there. */
    const elementOnRequest = (view: ElementView, request: HydratedServiceRequest): boolean =>
        (request.responderElements ?? []).some((r) => r.elementId === view.element.id)
        || (view.memberIds.length > 0 && view.memberIds.every((id) => onCrew(request, id)))
        || paints.some((p) => p.kind === 'element' && p.elementId === view.element.id && p.request.id === request.id);

    // The targets while somebody is held: an incident only for a unit (a person on a net is a radio
    // presence, not an on-duty element). A net is the board's (useCommsBoardActs).
    const isRequestTarget = (request: HydratedServiceRequest): boolean =>
        heldElement !== null
            ? !elementOnRequest(heldElement, request)
            : heldUser !== null && held?.source === 'unit' && !alreadyOnRequest(heldUser.id, request);

    /** Stage an element's tasking (the click and the drag stage exactly this). */
    const stageElement = (view: ElementView, request: HydratedServiceRequest) => stage({
        kind: 'element', elementId: view.element.id, label: view.label,
        callsign: view.element.kind === 'crew' ? view.element.callsign : null, memberIds: view.memberIds, request,
    });

    const clickRequest = (request: HydratedServiceRequest) => {
        if (heldElement) {
            // A row the element is already on is not a target: the hold stays, nothing is staged.
            if (!isRequestTarget(request)) return;
            stageElement(heldElement, request);
            release();
            return;
        }
        if (heldUser) {
            // A row the held unit is already on is not a target (nor any row for a person held off a net):
            // the hold stays, nothing is staged.
            if (!isRequestTarget(request)) return;
            stage({ kind: 'request', userId: heldUser.id, userName: heldUser.name, request });
            release();
            return;
        }
        // The record is addressable: the row navigates to it, no second modal host. Its first crumb and Esc come back here.
        viewRequestDetails(request, DISPATCH_ORIGIN);
    };

    // -- DRAG AND DROP onto an incident (the mouse path — the same pending commit; a net's is the board's) --
    // A unit card may land on an incident; a person on a net may not (a radio presence, not an on-duty element).
    const draggedElement: ElementView | null = dragged?.source === 'element' ? (elementViewById.get(dragged.elementId) ?? null) : null;
    const canDropOnRequest = (request: HydratedServiceRequest): boolean =>
        dragged !== null && (dragged.source === 'element'
            ? draggedElement !== null && !elementOnRequest(draggedElement, request)
            : dragged.source === 'unit' && pickableUnitIds.has(dragged.userId) && !alreadyOnRequest(dragged.userId, request));

    const handleDropOnRequest = (e: React.DragEvent, request: HydratedServiceRequest) => {
        e.preventDefault();
        if (dragged === null) return;
        if (!isMemberDrag(e) || !canDropOnRequest(request)) {
            // Not our drag, a person off a net, or a unit already on this row: nothing is staged.
            endDrag();
            return;
        }
        endDrag();
        if (dragged.source === 'element') {
            if (draggedElement) stageElement(draggedElement, request);
            return;
        }
        const user = usersById.get(String(dragged.userId));
        if (!user) return;
        stage({ kind: 'request', userId: user.id, userName: user.name, request });
    };

    const taskFor = (userId: number): HydratedServiceRequest | undefined =>
        activeRequestByUserId.get(userId) ?? latestCrewPaint(userId)?.request;

    return (
        <div className="h-full flex flex-col overflow-hidden">
            {/* The module's one header (lib/moduleNav.ts DISPATCH_NAV)
                   board and the MDT lookup are its two sections (the held lookup's handle rides the MDT tab), the two creates
                   its actions. The four readings and the lookup field are the content's toolbar under it.  */}
            <TabModuleHeader
                module="dispatch"
                sections={dispatchSections.map((s) => (s.key === 'mdt' && mdtTarget ? { ...s, label: `${s.label} · ${mdtTarget}` } : s))}
                here={dispatchHere}
                onTab={(k) => setTab(isDispatchTab(k) ? k : 'cad')}
                actions={<>
                    <ActionButton variant="ghost" size="sm" icon={<i className="fa-solid fa-user-pen text-[11px]" />} onClick={() => setIsAdHocModalOpen(true)} {...dialogIntent('ad-hoc')}>
                        Log ad-hoc
                    </ActionButton>
                    <ActionButton variant="primary" size="sm" icon={<i className="fa-solid fa-plus text-[11px]" />} onClick={() => setIsCreateModalOpen(true)}>
                        New request
                    </ActionButton>
                </>}
            />
            <div className="shrink-0 border-b border-line-2 bg-chrome/60 px-4 sm:px-5 md:px-8 py-3" data-testid="dispatch-toolbar">
                <div className="flex flex-col xl:flex-row xl:items-center gap-3">
                    <StatStrip cells={cells} data-testid="dispatch-stats" className="xl:shrink-0" />
                    {/* On the CAD board only: a quick way into the MDT section with the handle already looked up (the
                        MDT section has its own field, so the two never sit together). */}
                    {tab === 'cad' && (
                        // The handle field suggests the subjects on file the viewer may read as it is typed (the MDT's own field).
                        <HandleSearch
                            value={mdtQuery}
                            onChange={setMdtQuery}
                            onSubmit={runMdt}
                            reads={hasPermission('intel:view')}
                            label="Look up an RSI handle in the MDT"
                            placeholder="Look up an RSI handle in the MDT"
                            leadingIcon
                            inputClassName="border-accent-line"
                            className="flex-1 min-w-[180px] items-center"
                            data-testid="cad-mdt-jump"
                            button={(
                                <ActionButton type="submit" variant="ghost" size="sm" trailing={<i className="fa-solid fa-arrow-right text-[10px]" />}>
                                    Open in MDT
                                </ActionButton>
                            )}
                        />
                    )}
                </div>
            </div>

            {/* The strips: what is held, what is in its undo window, then what the last orders came
                   to — each a polite status.  */}
            {heldUser && (
                <HeldStrip
                    lead={<MemberAvatar person={heldUser} size={28} />}
                    title={held?.source === 'unit' ? `Assigning ${heldUser.name}` : `Moving ${heldUser.name}`}
                    hint={held?.source === 'unit'
                        ? (heldMovable ? 'Pick an incident to crew it, or a net to move their radio' : 'Pick an incident to crew it')
                        : 'Pick a net to move them to'}
                    onCancel={release}
                />
            )}
            {heldElement && (
                <HeldStrip
                    lead={<i className={cx('fa-solid text-[14px] text-accent w-7 text-center shrink-0', heldElement.element.kind === 'crew' ? 'fa-people-group' : 'fa-user')} aria-hidden="true" />}
                    title={`Assigning ${heldElement.label}`}
                    hint="Pick an incident to crew it"
                    onCancel={release}
                />
            )}
            {pending && <PendingStrip net={pending.kind === 'net'} message={pendingMessage(pending)} onUndo={undo} />}
            <OutcomeStrips outcomes={outcomes} onDismiss={dismissOutcome} />

            {/* The subject strip (12d, replacing the MDT's warrant row): the clients on live incidents, on the CAD board only. */}
            {tab === 'cad' && <SubjectStrip requests={activeRequests} />}

            {/* MAIN CONTENT AREA */}
            {tab === 'mdt' ? (
                <div className="flex-1 overflow-y-auto">
                    <MDTPanel
                        target={mdtTarget}
                        canViewIntel={canViewIntel}
                        onChangeTarget={(h) => { setMdtQuery(h); setMdtTarget(h); }}
                    />
                </div>
            ) : tab === 'crews' ? (
                // The crews on duty, the officer's stand-down and the viewer's own crew acts.
                <div className="flex-1 overflow-y-auto">
                    <CrewsTab taskedOn={taskedOnByElement} />
                </div>
            ) : tab === 'shifts' ? (
                // The keeper's Rota and the Cover, Personnel's own two.
                <div className="flex-1 overflow-y-auto">
                    <ShiftsTab />
                </div>
            ) : (
            // The comms board is Dispatch's third column, built to 330–470 px: at 1024 it keeps its 330.
            <div className="flex-1 min-h-0 overflow-y-auto lg:overflow-hidden grid grid-cols-1 content-start lg:content-normal lg:grid-cols-[minmax(0,1.1fr)_minmax(0,.95fr)_minmax(330px,.95fr)]">
                {/* INCIDENTS */}
                <section aria-label="Incidents" className="@container flex flex-col lg:min-h-0 border-b lg:border-b-0 lg:border-r border-line-2">
                    <header className="h-11 shrink-0 border-b border-line-2 bg-chrome flex items-center gap-2.5 px-4" data-testid="incidents-header">
                        <MonoLabel as="h3" size="sm" tone="accent" className="whitespace-nowrap">Incidents</MonoLabel>
                        {/* The open figure the server vouches for; over a window it cannot vouch for, the rows held as a floor. */}
                        {(openVouched !== null || activeRequests.length > 0) && (
                            <Chip size="sm" tone={(openVouched ?? activeRequests.length) > 0 ? 'risk' : 'neutral'} data-testid="incidents-count">
                                {openVouched !== null ? openVouched : `${activeRequests.length}+`}
                            </Chip>
                        )}
                        <span className="flex-1" />
                        <MonoLabel size="xs" tone="faint" className="hidden @min-[15rem]:inline">Newest</MonoLabel>
                    </header>
                    {/* The window holds the newest requests of every state; the open ones it does not hold are on Service requests. */}
                    {(olderOpen !== null ? olderOpen > 0 : windowCut) && (
                        <button
                            type="button"
                            onClick={() => openRequests(null)}
                            data-testid="incidents-older"
                            className="shrink-0 border-b border-line-2 px-4 py-2 text-left text-[12px] text-accent hover:text-accent-hover outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-accent-line"
                        >
                            {olderOpen !== null
                                ? `${olderOpen.toLocaleString('en-GB')} older open ${olderOpen === 1 ? 'request is' : 'requests are'} not shown`
                                : 'Older open requests may not be shown'}
                            <i className="fa-solid fa-arrow-right ml-2 text-[10px]" aria-hidden="true" />
                        </button>
                    )}
                    <div className="lg:flex-1 lg:min-h-0 lg:overflow-y-auto custom-scrollbar">
                        {activeRequests.length > 0 ? activeRequests.map(request => (
                            <IncidentRow
                                key={request.id}
                                request={request}
                                now={now}
                                icon={serviceIcons.get(request.serviceType) ?? 'fa-file-invoice'}
                                holding={holding}
                                target={isRequestTarget(request)}
                                paintedCrew={paintedCrewOn(request)}
                                callsigns={callsignsOn(request)}
                                dropAllowed={canDropOnRequest(request)}
                                onClick={() => clickRequest(request)}
                                onDrop={(e) => handleDropOnRequest(e, request)}
                            />
                        )) : requestsMeta === null ? (
                            // No window has landed: nothing may be called clear.
                            <ReadFailed density="band" words="Incidents couldn't be read." onRetry={() => refreshRequests()} />
                        ) : windowCut ? (
                            // A cut window that holds no open request says only that, never that the queue is clear.
                            <EmptyNote icon="fa-inbox" words={`None open in the latest ${requestsMeta.returned.toLocaleString('en-GB')} requests`} />
                        ) : (
                            <EmptyNote
                                icon="fa-inbox"
                                words="No incidents"
                                detail="The queue is clear. New requests appear here as they are filed."
                            />
                        )}
                    </div>
                </section>

                {/* UNITS ON DUTY */}
                <section ref={unitsColumnRef} aria-label="Units on duty" className="@container flex flex-col lg:min-h-0 border-b lg:border-b-0 lg:border-r border-line-2">
                    <header className="h-11 shrink-0 border-b border-line-2 bg-chrome flex items-center gap-2.5 px-4" data-testid="units-header">
                        <MonoLabel as="h3" size="sm" tone="accent" className="whitespace-nowrap outline-hidden" tabIndex={-1} data-testid="units-heading">Units on duty</MonoLabel>
                        {/* The chip counts what the column DRAWS. The strip's ON DUTY is the server's one
                               reading; when the two differ — a shift whose member is not on the viewer's
                               roster, a row this tab's clock lapsed — the header says so rather than let two
                               numbers disagree in silence. A board that could not be read is counted by
                               neither. */}
                        {!dutyUnknown && <Chip size="sm" tone="ok" data-testid="units-count">{onDutyUnits.length}</Chip>}
                        {shiftsOn && !dutyUnknown && onDutyUnits.length !== onDutyCount && (
                            <MonoLabel size="xs" tone="mute" data-testid="units-of-count">of {onDutyCount} on duty</MonoLabel>
                        )}
                        <span className="flex-1" />
                        {/* Said only while a card here can be picked up (a read card offers nothing to click). */}
                        {(pickableUnitIds.size > 0 || (canTask && elementViews.length > 0)) && (
                            <MonoLabel size="xs" tone="faint" className={`${anyToBringOn ? 'hidden @min-[28rem]:inline' : 'hidden @min-[18rem]:inline'} whitespace-nowrap`}>Click to assign</MonoLabel>
                        )}
                        {canBringOn && (
                            <BringOnControl
                                excludeIds={bringOnExcluded}
                                capabilities={capabilities}
                                offer={anyToBringOn}
                                onBringOn={bringOn}
                                onRefusalAfterClose={bringOnRefusedAfterClose}
                                onGone={focusUnitsHeading}
                            />
                        )}
                    </header>
                    <div className="lg:flex-1 lg:min-h-0 lg:overflow-y-auto custom-scrollbar p-3 flex flex-col gap-2">
                        {/* Each card an element, crews first then solos, one shape, in place of the unit cards of the shifts they hold. */}
                        {showElements && (elementsUnknown || elementViews.length > 0) && (
                            <section aria-label="Elements" data-testid="element-group" className="pb-2 flex flex-col gap-2">
                                <MonoLabel as="h4" size="sm" tone="accent">Elements ({elementsUnknown ? '·' : elementViews.length})</MonoLabel>
                                {elementsUnknown ? (
                                    <p className="text-[12px] text-mute" data-testid="elements-unknown">Elements couldn't be read.</p>
                                ) : elementViews.map((view) => {
                                    const card = (
                                        <ElementCard
                                            key={view.element.id}
                                            view={view}
                                            painted={latestElementPaint(view.element.id)}
                                            pickable={canTask}
                                            held={heldElement?.element.id === view.element.id}
                                            dimmed={holding && heldElement?.element.id !== view.element.id}
                                            onGrab={() => grabElement(view.element.id)}
                                            onDragStart={acts.handleElementDragStart}
                                            onDragEnd={acts.handleDragEnd}
                                        />
                                    );
                                    // dispatch-8: a solo's Clear is its one member's, in the unit row's shape; a crew keeps the place.
                                    if (!canClearDuty) return card;
                                    return (
                                        <div key={view.element.id} className="flex items-stretch gap-1.5" data-testid="unit-row">
                                            <div className="min-w-0 flex-1">{card}</div>
                                            <ClearBeside member={view.soloUser} {...clearProps} />
                                        </div>
                                    );
                                })}
                            </section>
                        )}
                        {onDutyUnits.length > 0 ? unitCards.map(unit => {
                            const card = (
                                <UnitCard
                                    key={unit.shift.id}
                                    unit={unit}
                                    now={now}
                                    task={taskFor(unit.user.id)}
                                    comms={acts.commsFor(unit.user.id)}
                                    held={held?.source === 'unit' && held.userId === unit.user.id}
                                    dimmed={holding && !(held?.source === 'unit' && held.userId === unit.user.id)}
                                    onGrab={() => grab(unit.user.id, 'unit')}
                                    onDragStart={acts.handleUnitDragStart}
                                    onDragEnd={acts.handleDragEnd}
                                    pickable={unitsPickable}
                                />
                            );
                            // dispatch-8: the clear sits beside the card, never in its button, and is gone while a hold is on.
                            // Every card keeps the same row whatever the hold, so a grab never remounts the card it focused;
                            // the clear's place stays (empty on the viewer's own card and during a hold), so the cards keep one width.
                            if (!canClearDuty) return card;
                            return (
                                <div key={unit.shift.id} className="flex items-stretch gap-1.5" data-testid="unit-row">
                                    <div className="min-w-0 flex-1">{card}</div>
                                    <ClearBeside member={unit.user} {...clearProps} />
                                </div>
                            );
                        }) : shiftsOn && dutyUnknown ? (
                            <ReadFailed density="band" words="Duty couldn't be read." onRetry={refreshDuty} />
                        ) : shiftsOn ? (
                            <EmptyNote
                                icon="fa-user-clock"
                                words="No units on duty"
                                detail="Personnel will appear here once they go on duty."
                            />
                        ) : (
                            // Off is said in words — the org never claims to be answering.
                            <EmptyNote
                                icon="fa-user-clock"
                                words="This org does not run shifts."
                                detail="Requests are still accepted; they wait for a member to see them."
                            />
                        )}
                        {/* Lapsed sits BELOW the live list as its own group: seen, with the reason, never dispatchable. */}
                        {lapsedUnits.length > 0 && (
                            <section aria-label="Lapsed" data-testid="lapsed-group" className="pt-2 flex flex-col gap-2">
                                <MonoLabel as="h4" size="sm" tone="mute">Lapsed ({lapsedUnits.length})</MonoLabel>
                                {lapsedUnits.map(unit => (
                                    <LapsedUnitCard key={unit.shift.id} unit={unit} prefs={fmt.prefs} />
                                ))}
                            </section>
                        )}
                    </div>
                </section>

                {/* COMMS — the board */}
                <CommsBoard {...acts.boardProps} />
            </div>
            )}
        </div>
    );
};

export default DispatchCenterView;
