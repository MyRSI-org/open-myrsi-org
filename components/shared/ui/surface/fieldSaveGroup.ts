import { createContext, useCallback, useContext, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';

// A row or panel of fields that save themselves, closed by one Done: each `useFieldSave` under `FieldSaveGroupContext`
// reports whether it holds a value not yet saved and whether its save was refused, and hands in its flush. Outside a
// provider the report goes nowhere.

interface Member { held: boolean; lost: boolean; flush: () => void }
type Report = (id: string, member: Member | null) => void;

export const FieldSaveGroupContext = createContext<Report | null>(null);

/** The field's side (`useFieldSave` calls it): its standing in the group it sits in, and nothing once it is gone. */
export function useFieldSaveGroupMember(held: boolean, lost: boolean, flush: () => void): void {
    const report = useContext(FieldSaveGroupContext);
    const id = useId();
    useEffect(() => {
        report?.(id, { held, lost, flush });
    }, [report, id, held, lost, flush]);
    useEffect(() => () => { report?.(id, null); }, [report, id]);
}

/**
 * A field that checks its value before it sends (a time that must parse): while `bad` it holds the row's Done open with its
 * words under the field, as a refused save does. Done's press runs `check` first (the field's Enter: a value that parses is
 * sent, one that does not turns bad).
 */
export function useCheckedGroupMember(bad: boolean, check: () => void): void {
    const checkRef = useRef(check);
    useLayoutEffect(() => { checkRef.current = check; });
    const flush = useCallback(() => checkRef.current(), []);
    useFieldSaveGroupMember(false, bad, flush);
}

/**
 * The row's side: `done` sends what every field holds and closes the row through `onDone` only once nothing is held and no
 * save was refused. A refusal keeps it open, its words under the field; Done is pressed again once it is put right.
 */
export function useDoneOnceSaved(onDone: () => void): { report: Report; done: () => void; closing: boolean } {
    const flushes = useRef(new Map<string, () => void>());
    // What each field last reported. The close reads it, not only the render's marks: a field that Done's own press turned
    // held or bad reports it in the same commit as the close (a field's effect runs before this hook's), a render early.
    const latest = useRef(new Map<string, { held: boolean; lost: boolean }>());
    const [marks, setMarks] = useState<ReadonlyMap<string, { held: boolean; lost: boolean }>>(() => new Map());
    const report = useCallback<Report>((id, member) => {
        if (member) {
            flushes.current.set(id, member.flush);
            latest.current.set(id, { held: member.held, lost: member.lost });
        } else {
            flushes.current.delete(id);
            latest.current.delete(id);
        }
        setMarks((prev) => {
            const was = prev.get(id);
            if (member ? was !== undefined && was.held === member.held && was.lost === member.lost : was === undefined) return prev;
            const next = new Map(prev);
            if (member) next.set(id, { held: member.held, lost: member.lost }); else next.delete(id);
            return next;
        });
    }, []);
    let lost = false;
    for (const m of marks.values()) lost ||= m.lost;
    const [closing, setClosing] = useState(false);
    // A refusal ends the close: Done is pressed again once it is put right.
    if (closing && lost) setClosing(false);
    const onDoneRef = useRef(onDone);
    useEffect(() => { onDoneRef.current = onDone; });
    // One close per press of Done.
    const closedRef = useRef(false);
    useEffect(() => {
        if (!closing || closedRef.current) return;
        for (const m of latest.current.values()) if (m.held || m.lost) return;
        closedRef.current = true;
        onDoneRef.current();
    }, [closing, marks]);
    const done = useCallback(() => {
        closedRef.current = false;
        for (const flush of flushes.current.values()) flush();
        setClosing(true);
    }, []);
    return { report, done, closing };
}
