import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useCommsNets } from '../../../contexts/DataContext';
import { useNotification } from '../../../contexts/NotificationContext';
import type { NetLive } from '../../../contexts/RadioContext';
import type { DockNetTarget } from '../../../lib/commsVoice';
import type { CommsMoveResult } from '../../../types';
import { usePendingAct } from '../../shared/ui/surface/usePendingAct';
import { chunkTargets, moveFailureLine, moveLines, outcomeLines, type MoveLine } from '../../views/operations/dispatch/commsBoardModel';

/** One order out from the dock: who it moves and the net it moves them to. */
interface MovePaint { ids: readonly number[]; to: string }

/**
 * How long a move the server says it made may keep painting while LiveKit still shows the person where they were: the
 * reading normally lands within a second or two, and this is the backstop, so a paint never outlives its truth.
 */
export const DOCK_MOVE_GRACE_MS = 10_000;

export interface DockMoves {
    /** The net a member is shown moving to, from the press until the answer (a move made: until the reading shows it). */
    movingTo: (memberId: number) => string | null;
    /**
     * The answers for moves made from a net row (its room), in the board's sentences, until dismissed or the next move made
     * from it with none out: a move answered while another from the row is out adds its lines, never replaces them.
     */
    answers: ReadonlyMap<string, readonly MoveLine[]>;
    dismiss: (room: string) => void;
    /** One order per 25 (`chunkTargets`), each painted at once; the answer is said on the row it was made from. */
    move: (fromRoom: string, people: readonly { id: number; name: string }[], to: DockNetTarget) => Promise<void>;
}

/**
 * The dock's moves (a wing lead's "Move to…" and "Move everyone here") through the kit's `usePendingAct`, as the Dispatch
 * board paints its own; the person shows moving at once, and the answer is said where the move was made, never in a toast. A
 * move the server made keeps its paint until LiveKit's reading moves the person (or `DOCK_MOVE_GRACE_MS`); an ask, an
 * invitation or a refusal drops it at the answer, which says what happened. An order that did not go (or may not have) takes
 * the paint back, said in the board's words for it (`moveFailureLine`, no "Check the board.": a wing lead may not open it).
 * An answer that lands after the dock body has gone (settings, collapsed, closed) has no row to be said on: its refusal and
 * doubt lines are toasts.
 */
export function useDockMoves(live: Readonly<Record<string, NetLive>>): DockMoves {
    const { moveManyToNet } = useCommsNets();
    // Who is on which net, and nothing else: a speaking light changing is not a new reading of where people are.
    const where = useMemo(() => Object.entries(live)
        .map(([room, l]) => `${room}:${l.people.map((p) => p.identity).sort().join(',')}`)
        .sort()
        .join('|'), [live]);
    // Bumped to let go of a settled paint without a new reading: an answer that moved nobody, or the grace running out.
    const [letGo, setLetGo] = useState(0);
    const failures = useRef(new WeakMap<object, unknown>());
    const send = useCallback(async (_action: string, payload: Record<string, unknown>) => {
        try {
            return await moveManyToNet(payload.targetUserIds as number[], payload.roomName as string);
        } catch (e) {
            failures.current.set(payload, e);
            throw e;
        }
    }, [moveManyToNet]);
    const pa = usePendingAct<MovePaint>({ slice: `${where}#${letGo}`, send });
    const [answers, setAnswers] = useState<ReadonlyMap<string, readonly MoveLine[]>>(() => new Map());
    const timers = useRef(new Set<ReturnType<typeof setTimeout>>());
    useEffect(() => {
        const live = timers.current;
        return () => { for (const t of live) clearTimeout(t); live.clear(); };
    }, []);
    const { act } = pa;
    const { addToast } = useNotification();
    const mountedRef = useRef(true);
    useEffect(() => {
        mountedRef.current = true;
        return () => { mountedRef.current = false; };
    }, []);
    // Moves out from each row: its answer starts afresh only for a move made with none out from it.
    const outFrom = useRef(new Map<string, number>());

    const move = useCallback(async (fromRoom: string, people: readonly { id: number; name: string }[], to: DockNetTarget) => {
        const names = new Map(people.map((p) => [p.id, p.name]));
        const nameOf = (id: number): string => names.get(id) ?? 'A member';
        const out = outFrom.current.get(fromRoom) ?? 0;
        outFrom.current.set(fromRoom, out + 1);
        if (out === 0) setAnswers((p) => { if (!p.has(fromRoom)) return p; const n = new Map(p); n.delete(fromRoom); return n; });
        const results: CommsMoveResult[] = [];
        const failed: MoveLine[] = [];
        try {
            for (const chunk of chunkTargets(people.map((p) => p.id))) {
                const payload = { targetUserIds: chunk, roomName: to.room };
                // Keyed by who it moves: a second order for the same people waits for the first, anyone else's goes at once.
                const key = `move:${[...chunk].sort((a, b) => a - b).join(',')}`;
                const res = await act({ key, paint: { ids: chunk, to: to.name }, action: 'comms:move', payload, reconcile: () => undefined });
                if (res.ok) results.push(...(res.value as CommsMoveResult[]));
                // Not sent at all (it waited behind one for the same people that was refused): it was not moved, in those words.
                else failed.push(moveFailureLine(chunk.map(nameOf), failures.current.get(payload) ?? Object.assign(new Error(res.words), { status: 409 }), null));
            }
        } finally {
            const left = (outFrom.current.get(fromRoom) ?? 1) - 1;
            if (left > 0) outFrom.current.set(fromRoom, left);
            else outFrom.current.delete(fromRoom);
        }
        const lines = outcomeLines(moveLines(results, nameOf, to.name), failed);
        if (results.length > 0 && results.every((r) => r.outcome === 'moved')) {
            const t = setTimeout(() => { timers.current.delete(t); setLetGo((n) => n + 1); }, DOCK_MOVE_GRACE_MS);
            timers.current.add(t);
        } else {
            setLetGo((n) => n + 1);
        }
        if (!mountedRef.current) {
            // The paint made the move look under way; with no row left to say it on, what went wrong is a toast.
            for (const line of lines) if (line.tone === 'risk') addToast(line.text, null, '', { variant: 'error' });
            return;
        }
        if (lines.length > 0) setAnswers((p) => new Map(p).set(fromRoom, outcomeLines(p.get(fromRoom) ?? [], lines)));
    }, [act, addToast]);

    const moving = useMemo(() => {
        const out = new Map<number, string>();
        for (const paint of pa.pending.values()) for (const id of paint.ids) out.set(id, paint.to);
        return out;
    }, [pa.pending]);
    const movingTo = useCallback((memberId: number) => moving.get(memberId) ?? null, [moving]);
    const dismiss = useCallback((room: string) => setAnswers((p) => { const n = new Map(p); n.delete(room); return n; }), []);
    return { movingTo, answers, dismiss, move };
}
