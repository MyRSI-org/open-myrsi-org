import type React from 'react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { CommsMoveResult, User } from '../../../../types';
import { useCommsNets, useData } from '../../../../contexts/DataContext';
import { useMembers } from '../../../../contexts/MembersContext';
import { useConfig } from '../../../../contexts/ConfigContext';
import { useAuth, useFormatDate } from '../../../../contexts/AuthContext';
import { useNavigation } from '../../../../contexts/NavigationContext';
import { useCommsBoard } from '../../../../hooks/useCommsBoard';
import { isKnownComplete } from '../../../../lib/listMeta';
import { STARCOMMS_UI_ENABLED } from '../../../../featureFlags';
import { useHail } from './useHail';
import type { CommsBoardProps, PaintedPerson } from './CommsBoard';
import {
    boardRows, canMovePerson, chunkTargets, ledUnitIdsOf, moveFailureLine, moveLines, outcomeLines, placesEveryone, presenceOf,
    discordPlacesEveryone, discordPresenceOf, onDiscordRoom,
    type BoardPowers, type BoardRow, type MoveLine,
} from './commsBoardModel';

/*
 * The comms board's acts, wherever it is mounted: its read, who may move whom, the gesture (hold or drag), the window and
 * the answers. Dispatch mounts it as its third column, OPERATE › Comms for a comms manager without Dispatch; both draw
 * CommsBoard from `boardProps` and the strips (BoardStrips) from the window and the answers, so the two boards are one
 * behaviour.
 *
 * The gesture: a person on a net is held by a click or dragged, and Dispatch's unit cards and elements are held the same way
 * (the caller says which unit card can still be picked up, `unitOf`, and which element is still drawn, `elementDrawn`). ONE
 * hold at a time; Esc releases it, attached only while one is held.
 *
 * The commit: a drop is PENDING for ASSIGN_UNDO_MS, painted at once, undoable, then ONE write. Nothing about the window reaches
 * the server; unmount, pagehide and a hidden tab flush it so a closed tab loses nothing (the page-hide flush sends with
 * `keepalive`). The paint is a LIST (the pending drop + every in-flight write). A net move paints until its ANSWER (moved,
 * asked, invited or refused), said in the outcome strip; Dispatch's crew writes share the window (`sendOther`) and end their
 * paint by the data (`settled`).
 *
 * The move is `comms:move { targetUserIds, roomName }`: a comms manager's (comms:manage, radio:manage its alias), or a unit
 * lead's for the members of a unit they lead; the server re-checks both and authorises the net AS EACH TARGET. A net is a
 * target only for a person the viewer may move (hidden, not disabled), never an operation's net, and nobody is offered a move
 * of themselves.
 */

/** The undo window: a drop is painted and held this long before the one write goes. */
export const ASSIGN_UNDO_MS = 3_000;

/** The outcome strips kept on screen at once (newest first); each one is dismissed by its reader. */
export const OUTCOME_STRIPS_MAX = 3;

/** The type a member's drag carries, so a drop can tell it from anything else dragged onto the page. */
export const MEMBER_DRAG_TYPE = 'application/x-myrsi-member';

/** Where a drag or a hold started: a unit card (an on-duty element) or a person on a net (a radio presence). */
export type HoldSource = 'unit' | 'person';
/** Or an element card (a solo or a crew, Elements mode and above), held by its id. */
export type HoldRecord = { userId: number; source: HoldSource } | { source: 'element'; elementId: string };

/** The net a move goes to: its room and its name (the order's snapshot is the server's). */
export interface NetTarget { room: string; name: string }

/** A net order in the window or on its way. */
export type NetOrder = { kind: 'net'; userIds: number[]; names: string[]; net: NetTarget };

/** An order's answer, said in the strip until its reader dismisses it. */
export interface OutcomeStrip { id: number; lines: MoveLine[] }

/** The types a drag event lists (a browser lists them on every drag event), or null when it lists none at all. */
const dragTypes = (e: React.DragEvent): string[] | null => {
    const types = (e as { dataTransfer?: { types?: ArrayLike<string> | null } | null }).dataTransfer?.types;
    return types === undefined || types === null ? null : Array.from(types);
};

const isNetOrder = <O,>(rec: NetOrder | O): rec is NetOrder => (rec as { kind?: unknown }).kind === 'net';

export interface CommsBoardActsOptions<O> {
    /** Read the board (only while it is on screen). */
    enabled: boolean;
    /** The roster by id (LiveKit identities are member ids as strings). */
    usersById: ReadonlyMap<string, User>;
    /** Dispatch: the member of a unit card that can still be picked up, else null (a held unit is then released). */
    unitOf?: (userId: number) => User | null;
    /** Dispatch: an element card the console still draws (a held element is released otherwise). */
    elementDrawn?: (elementId: string) => boolean;
    /** Dispatch: the window's other writes (a crew), sent at the flush; `done` ends the paint. */
    sendOther?: (rec: O, keepalive: boolean, done: () => void) => void;
    /** Dispatch: a crew write the data now carries has finished painting. */
    settled?: (rec: O) => boolean;
}

export function useCommsBoardActs<O extends { kind: string } = never>(opts: CommsBoardActsOptions<O>) {
    const { enabled, usersById, unitOf, elementDrawn, sendOther, settled } = opts;
    const { rpcAction, orgMeta } = useData();
    const { moveManyToNet } = useCommsNets();
    const { usersMeta, units = [] } = useMembers();
    const { starCommsConfig } = useConfig();
    const { hasPermission, currentUser } = useAuth();
    const fmt = useFormatDate();
    const { setActiveView } = useNavigation();
    const hail = useHail();

    // -- THE READ -- comms:board, scoped by the server to the nets the viewer can hear (a comms manager: every net). The
    // hook asks one request at a time, keeps only the latest answer, and turns a failure into "unavailable", never an
    // empty board.
    const board = useCommsBoard({ rpc: rpcAction, enabled });
    const boardView = board.view;
    const refreshBoard = board.refresh;
    const livekit = boardView.kind === 'board' ? boardView.livekit : null;
    // The reading (live, or as of its time: the group's line says which) draws the rows.
    const readingLive = livekit?.kind === 'reading' ? livekit.freshness === 'live' : null;
    const readingRooms = livekit?.kind === 'reading' ? livekit.read.activeChannels : null;
    const rows = useMemo(() => {
        if (boardView.kind !== 'board') return { livekit: [] as BoardRow[], discord: [] as BoardRow[], written: [] as BoardRow[] };
        const reading = readingRooms !== null && readingLive !== null ? { live: readingLive, activeChannels: readingRooms } : null;
        // Discord's reading is live, or as of its time, on this tab's clock as LiveKit's is (boardDiscordView).
        const discordLive = boardView.discord.kind === 'reading' && boardView.discord.freshness === 'live';
        return boardRows(boardView.read.nets, reading, usersById, { read: boardView.read.discord, live: discordLive });
    }, [boardView, readingLive, readingRooms, usersById]);
    // Only a LIVE reading may speak for right now: who is where, and "already on this net".
    const liveRooms = readingLive ? readingRooms : null;
    const presence = useMemo(() => (liveRooms ? presenceOf(liveRooms) : null), [liveRooms]);
    const netNameByRoom = useMemo(() => new Map([...rows.livekit, ...rows.discord.filter((r) => r.takesMoves)].map((r) => [r.net.room as string, r.net.name])), [rows]);
    // Who a LIVE Discord reading places on a Discord net (member id → its name).
    const discordPresence = useMemo(() => discordPresenceOf(rows.discord), [rows]);
    // "Not on these nets" needs every room's list: presence cannot place anybody in a room it could not read. While Discord is
    // watched it needs every Discord net read live too: an unavailable or as-of Discord row may hold them.
    const presenceWhole = liveRooms !== null && placesEveryone(liveRooms) && discordPlacesEveryone(rows.discord);

    // "Not on this roster" is a claim only a complete roster can make.
    const rosterComplete = isKnownComplete(usersMeta);

    // Who may move whom (hide, don't disable): a comms manager anyone; a unit lead the members of a unit they lead. Never the
    // viewer themselves.
    const powers = useMemo<BoardPowers>(() => ({
        manager: hasPermission('comms:manage'),
        ledUnitIds: ledUnitIdsOf(units, currentUser?.id),
        viewerId: currentUser?.id ?? null,
    }), [hasPermission, units, currentUser?.id]);

    // Star Comms on the board: the comms:manage reads, with the module on, its provider chosen and its shard set up (the
    // server re-gates every read; this only hides the panel).
    const starCommsFeature = orgMeta?.features?.starcomms as { enabled?: boolean; provider?: string } | undefined;
    const showStarComms = STARCOMMS_UI_ENABLED
        && powers.manager
        && !!starCommsFeature?.enabled
        && starCommsFeature?.provider === 'starcomms'
        && !!starCommsConfig?.configured;

    // -- THE GESTURE: hold a unit, an element or a person on a net, drop it on a target --
    const [held, setHeld] = useState<HoldRecord | null>(null);
    const heldUser: User | null = held === null || held.source === 'element'
        ? null
        : held.source === 'unit'
            ? (unitOf?.(held.userId) ?? null)
            : (usersById.get(String(held.userId)) ?? null);
    const heldElementDrawn = held?.source === 'element' && (elementDrawn?.(held.elementId) ?? false);
    // A held unit whose shift lapsed under the cursor (or a person who left the roster, or an element that stood down) is released.
    if (held !== null && heldUser === null && !heldElementDrawn) setHeld(null);
    const holding = heldUser !== null || heldElementDrawn;
    // The nets are part of the gesture only for somebody the viewer may move (hide, don't disable).
    const heldMovable = heldUser !== null && canMovePerson(heldUser, powers);

    useEffect(() => {
        // Esc releases the hold: attached only while one is held, so Esc is never swallowed otherwise (a modal above this
        // view keeps its own Esc).
        if (!holding) return;
        const onKey = (e: KeyboardEvent) => {
            if (e.key !== 'Escape') return;
            e.preventDefault();
            setHeld(null);
        };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
    }, [holding]);

    const release = useCallback(() => setHeld(null), []);
    const grab = useCallback((userId: number, source: HoldSource) => {
        setHeld((h) => (h !== null && h.source !== 'element' && h.userId === userId && h.source === source ? null : { userId, source }));
    }, []);
    const grabElement = useCallback((elementId: string) => {
        setHeld((h) => (h !== null && h.source === 'element' && h.elementId === elementId ? null : { source: 'element', elementId }));
    }, []);

    // -- THE COMMIT: painted at once, held for the window, then ONE write -- `pending` is the drop in its window (the strip with
    // UNDO); `pendingRef` is what the timer writes, read from handlers and the flush so the latest drop wins without a render
    // in between; `writes` is every write that left the window and is still painting: the paint is a LIST, so a second drop
    // never hides the first's.
    const [pending, setPending] = useState<NetOrder | O | null>(null);
    const [writes, setWrites] = useState<Array<{ rec: NetOrder | O }>>([]);
    const [outcomes, setOutcomes] = useState<OutcomeStrip[]>([]);
    const pendingRef = useRef<NetOrder | O | null>(null);
    const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const outcomeIdRef = useRef(0);
    const mountedRef = useRef(true);

    const clearTimer = () => {
        if (timerRef.current !== null) {
            clearTimeout(timerRef.current);
            timerRef.current = null;
        }
    };

    const dropWrite = useCallback((rec: NetOrder | O) => {
        setWrites((ws) => ws.filter((w) => w.rec !== rec));
    }, []);

    const showOutcome = useCallback((lines: MoveLine[]) => {
        if (!mountedRef.current || lines.length === 0) return;
        const id = ++outcomeIdRef.current;
        setOutcomes((os) => [{ id, lines }, ...os].slice(0, OUTCOME_STRIPS_MAX));
    }, []);
    const dismissOutcome = useCallback((id: number) => {
        setOutcomes((os) => os.filter((x) => x.id !== id));
    }, []);

    /**
     * A net order: the one write (or, past 25 members, one order per 25, in order). Its answer is the paint's end: the strip
     * says what happened, and the board asks LiveKit again at once.
     */
    const sendNetOrder = useCallback(async (rec: NetOrder, keepalive: boolean) => {
        const named = new Map(rec.userIds.map((id, i) => [id, rec.names[i]]));
        const nameOf = (id: number): string => named.get(id) ?? usersById.get(String(id))?.name ?? 'A member';
        const results: CommsMoveResult[] = [];
        const lines: MoveLine[] = [];
        for (const chunk of chunkTargets(rec.userIds)) {
            try {
                results.push(...await (keepalive ? moveManyToNet(chunk, rec.net.room, { keepalive: true }) : moveManyToNet(chunk, rec.net.room)));
            } catch (err) {
                lines.push(moveFailureLine(chunk.map(nameOf), err));
            }
        }
        if (!mountedRef.current) return;
        dropWrite(rec);
        showOutcome(outcomeLines(moveLines(results, nameOf, rec.net.name), lines));
        refreshBoard();
    }, [moveManyToNet, usersById, dropWrite, showOutcome, refreshBoard]);

    /**
     * The one write. `keepalive` is for the page-hide / hidden-tab flush ONLY: the browser terminates a document's in-flight
     * fetches on unload unless the request asked to outlive it. The timer, the unmount and the second-drop flush pass nothing.
     */
    const flush = useCallback((flushOpts?: { keepalive?: boolean }) => {
        const rec = pendingRef.current;
        if (!rec) return;
        pendingRef.current = null;
        clearTimer();
        setPending(null);
        setWrites((ws) => [...ws, { rec }]);
        const keepalive = flushOpts?.keepalive === true;
        if (isNetOrder(rec)) {
            void sendNetOrder(rec, keepalive);
            return;
        }
        if (sendOther) sendOther(rec, keepalive, () => dropWrite(rec));
        else dropWrite(rec);
    }, [sendNetOrder, sendOther, dropWrite]);

    // The latest flush behind a stable ref: the unmount cleanup, the page-hide listeners and the window timer all call
    // through it, so none of them can fire a stale closure or re-subscribe when a context callback changes identity.
    const flushRef = useRef(flush);
    useEffect(() => {
        flushRef.current = flush;
    }, [flush]);

    // Unmount ⇒ flush: the write happens; nothing is lost because the page was left. Any strip an answer would have shown
    // goes with the page.
    useEffect(() => {
        mountedRef.current = true;
        return () => {
            flushRef.current();
            mountedRef.current = false;
        };
    }, []);

    // pagehide / a hidden tab ⇒ flush for the same reason, with keepalive, so the request survives the document it was sent from.
    useEffect(() => {
        const onVisibility = () => {
            if (document.visibilityState === 'hidden') flushRef.current({ keepalive: true });
        };
        const onPageHide = () => flushRef.current({ keepalive: true });
        document.addEventListener('visibilitychange', onVisibility);
        window.addEventListener('pagehide', onPageHide);
        return () => {
            document.removeEventListener('visibilitychange', onVisibility);
            window.removeEventListener('pagehide', onPageHide);
        };
    }, []);

    /** UNDO inside the window: nothing was written; the paint reverts. */
    const undo = useCallback(() => {
        pendingRef.current = null;
        clearTimer();
        setPending(null);
    }, []);

    /** Stage a drop. ONE pending at a time: a second drop flushes the first immediately. */
    const stage = useCallback((rec: NetOrder | O) => {
        flushRef.current();
        pendingRef.current = rec;
        setPending(rec);
        timerRef.current = setTimeout(() => {
            timerRef.current = null;
            flushRef.current();
        }, ASSIGN_UNDO_MS);
    }, []);

    // -- THE PAINT LIST: every in-flight write (oldest first), then the pending drop --
    // A lookup takes the NEWEST paint for a member. A net paint ends at its answer; a crew paint when the data carries it.
    const paints = useMemo<Array<NetOrder | O>>(
        () => [...writes.map((w) => w.rec), ...(pending ? [pending] : [])],
        [writes, pending],
    );
    const shownInData = (rec: NetOrder | O): boolean => !isNetOrder(rec) && (settled?.(rec) ?? false);
    // A crew write the data now carries has finished painting: drop it before this render commits (a guarded setState during
    // render, as the hold's release above; never in the promise's settle, which lands before the refetch).
    if (writes.some((w) => shownInData(w.rec))) setWrites((ws) => ws.filter((w) => !shownInData(w.rec)));

    const latestNetPaint = (userId: number): NetOrder | undefined => {
        for (let i = paints.length - 1; i >= 0; i -= 1) {
            const p = paints[i];
            if (isNetOrder(p) && p.userIds.includes(userId)) return p;
        }
        return undefined;
    };
    /** People painted onto each net: each member on the net their newest paint names. */
    const paintsByRoom = useMemo(() => {
        const map = new Map<string, PaintedPerson[]>();
        const newest = new Map<number, { room: string; name: string }>();
        for (const p of paints) {
            if (!isNetOrder(p)) continue;
            p.userIds.forEach((id, i) => newest.set(id, { room: p.net.room, name: p.names[i] ?? 'A member' }));
        }
        for (const [userId, { room, name }] of newest) {
            const list = map.get(room) ?? [];
            list.push({ userId, name });
            map.set(room, list);
        }
        return map;
    }, [paints]);

    /** The member is on this net already: LiveKit's live reading has them talking there, or a paint moves them there. */
    const alreadyOnNet = (userId: number, room: string): boolean => {
        if (presence?.get(String(userId))?.[0] === room) return true;
        // A live Discord reading already has them in the channel.
        if (onDiscordRoom(rows.discord, room, userId)) return true;
        return latestNetPaint(userId)?.net.room === room;
    };

    // A net is a target only for somebody the viewer may move, not where they are already.
    const isNetTarget = (row: BoardRow): boolean =>
        heldMovable && heldUser !== null && row.takesMoves && row.net.room !== null && !alreadyOnNet(heldUser.id, row.net.room);

    const netOf = (row: BoardRow): NetTarget => ({ room: row.net.room as string, name: row.net.name });

    /** Move here: the click path. The drag path below stages exactly this. */
    const moveHere = (row: BoardRow) => {
        if (!heldUser || !isNetTarget(row)) return;
        stage({ kind: 'net', userIds: [heldUser.id], names: [heldUser.name], net: netOf(row) });
        setHeld(null);
    };

    /** "Move everyone here to…": one order for everybody the viewer may move off a net, onto another. */
    const moveEveryone = (people: User[], to: BoardRow) => {
        if (!to.takesMoves || to.net.room === null) return;
        const movable = people.filter((u) => canMovePerson(u, powers) && !alreadyOnNet(u.id, to.net.room as string));
        if (movable.length === 0) return;
        setHeld(null);
        stage({ kind: 'net', userIds: movable.map((u) => u.id), names: movable.map((u) => u.name), net: netOf(to) });
    };

    // -- DRAG AND DROP (the mouse path: the same pending commit) --
    // The record says where the drag began: a unit card may land on an incident or a net; a person on a net may land on a NET
    // only (a radio presence, not an on-duty element: an incident ignores it). The record lives exactly as long as its drag:
    // dragend clears it (dropped anywhere, or cancelled), and a drop that is not one of ours (selected text, a link, a file) is
    // never read as it, else a drag let go outside a target would leave somebody to be staged by the next thing dropped here.
    const [dragged, setDragged] = useState<HoldRecord | null>(null);
    const draggedUser = dragged === null || dragged.source === 'element' ? null : (usersById.get(String(dragged.userId)) ?? null);
    // Does the drag in hand carry MEMBER_DRAG_TYPE? Only then can a drop be told from somebody else's. A browser that will not
    // carry the type still drags, and its drops go by the record alone (dragend still clears it).
    const typedDragRef = useRef(false);

    const handleDragStart = (e: React.DragEvent, userId: number, source: HoldSource) => {
        setDragged({ userId, source });
        e.dataTransfer.effectAllowed = 'copyMove';
        try {
            e.dataTransfer.setData(MEMBER_DRAG_TYPE, String(userId));
        } catch {
            // Refused: the drag goes on without the type.
        }
        typedDragRef.current = dragTypes(e)?.includes(MEMBER_DRAG_TYPE) === true;
    };
    const handleUnitDragStart = (e: React.DragEvent, userId: number) => handleDragStart(e, userId, 'unit');
    /** An element card's drag, typed as a member drag so a drop can still tell it from text, a link or a file. */
    const handleElementDragStart = (e: React.DragEvent, elementId: string) => {
        setDragged({ source: 'element', elementId });
        e.dataTransfer.effectAllowed = 'copyMove';
        try {
            e.dataTransfer.setData(MEMBER_DRAG_TYPE, `element:${elementId}`);
        } catch {
            // Refused: the drag goes on without the type.
        }
        typedDragRef.current = dragTypes(e)?.includes(MEMBER_DRAG_TYPE) === true;
    };
    const handlePersonDragStart = (e: React.DragEvent, user: User) => handleDragStart(e, user.id, 'person');
    const handleDragEnd = () => {
        setDragged(null);
        typedDragRef.current = false;
    };
    /** The drag is spent (dropped on a target, ours or not): nothing it carried can be staged by a later drop. */
    const endDrag = () => setDragged(null);
    /** Is this drop one of ours? After a typed drag, a drop must carry the type: text, a link or a file does not. */
    const isMemberDrag = (e: React.DragEvent): boolean => {
        if (!typedDragRef.current) return true;
        const types = dragTypes(e);
        return types === null || types.includes(MEMBER_DRAG_TYPE);
    };

    const canDropOnNet = (row: BoardRow): boolean =>
        draggedUser !== null && canMovePerson(draggedUser, powers) && row.takesMoves && row.net.room !== null
        && !alreadyOnNet(draggedUser.id, row.net.room);

    const handleDropOnNet = (e: React.DragEvent, row: BoardRow) => {
        e.preventDefault();
        if (dragged === null) return;
        const ok = isMemberDrag(e) && canDropOnNet(row);
        const user = draggedUser;
        setDragged(null);
        if (!ok || !user) return;
        stage({ kind: 'net', userIds: [user.id], names: [user.name], net: netOf(row) });
    };

    /**
     * A member's comms chip: the net a painted move puts them on, else the net LiveKit has them talking on, else the Discord
     * net a live Discord reading has them in. Without a LIVE reading there is no chip at all: "Not on these nets" and a net's
     * name are claims about right now. "Not on these nets" is true on any board, a manager's or a hear-scoped one, but only
     * from a LiveKit reading that read every room's list and, while Discord is watched, a live reading of every Discord net.
     */
    const commsFor = (userId: number): string | null | undefined => {
        const painted = latestNetPaint(userId);
        if (painted) return painted.net.name;
        const room = presence?.get(String(userId))?.[0];
        if (room) return netNameByRoom.get(room) ?? room;
        const onDiscord = discordPresence.get(userId);
        if (onDiscord !== undefined) return onDiscord;
        return presenceWhole ? null : undefined;
    };

    /** CommsBoard's props: the read, the powers, the gesture and the acts (All stations is the board's own composer). */
    const boardProps: CommsBoardProps = {
        view: boardView,
        refreshing: board.refreshing,
        onRefresh: refreshBoard,
        rows,
        rosterComplete,
        powers,
        showStarComms,
        prefs: fmt.prefs,
        heldUserId: heldUser?.id ?? null,
        gesture: heldMovable,
        isTarget: isNetTarget,
        dropAllowed: canDropOnNet,
        onMoveHere: moveHere,
        onDropOnRow: handleDropOnNet,
        onPersonGrab: (user) => grab(user.id, 'person'),
        onPersonDragStart: handlePersonDragStart,
        onPersonDragEnd: handleDragEnd,
        onMoveEveryone: moveEveryone,
        paintsByRoom,
        onOpenLog: () => setActiveView('comms-log'),
        onHail: hail,
    };

    return {
        boardProps,
        powers,
        // the gesture
        held, heldUser, heldMovable, holding, release, grab, grabElement,
        dragged, isMemberDrag, endDrag, handleUnitDragStart, handleElementDragStart, handleDragEnd,
        // the window and its answers
        pending, paints, stage, undo, outcomes, dismissOutcome,
        // the comms chip
        commsFor,
    };
}
