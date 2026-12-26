import { useMemo, useRef, useState } from 'react';
import { academyErrWords } from '../academyRefusal';
import { useData } from '../../../../contexts/DataContext';
import { useNotification } from '../../../../contexts/NotificationContext';
import type { AcademyAttendance } from '../../../../lib/academy';
import type { AcademyRosterLine, AcademyRunRecord } from '../../../../lib/academyReads';

/** The refusal's own words, never its support reference. */
const errWords = academyErrWords;

interface Tap { mark: AcademyAttendance; saved: boolean }

/**
 * Attendance saved per tap, for the roster and the verdict grid: each tap one `academy:set_attendance` of that learner
 * alone, shown at once. One learner's writes go one after another: a tap made while one is under way waits behind it, and
 * only the latest waits (arrowing Present to Excused saves twice, ending on Excused), so what is saved is the last tap. A
 * tap's copy goes with the first record read after that learner's last write settled, whatever the read carries (the
 * server's mark, never ours kept over it), adjusted as the new rows render, never in an effect. A refusal drops what waits,
 * says the server's words and reads again.
 */
export function useAttendanceMarks(run: AcademyRunRecord, reload: () => void) {
    const { rpcAction } = useData();
    const { addToast } = useNotification();
    const [taps, setTaps] = useState<ReadonlyMap<string, Tap>>(() => new Map());
    // Per learner with a write under way: the latest tap waiting behind it (null: none).
    const waiting = useRef(new Map<string, AcademyAttendance | null>());
    const rows = run.roster.rows;
    const [seenRows, setSeenRows] = useState(rows);
    if (seenRows !== rows) {
        setSeenRows(rows);
        if ([...taps.values()].some((t) => t.saved)) setTaps(new Map([...taps].filter(([, t]) => !t.saved)));
    }

    const send = async (enrollmentId: string, attendance: AcademyAttendance): Promise<void> => {
        try {
            await rpcAction('academy:set_attendance', { sessionId: run.id, entries: [{ enrollmentId, attendance }] });
        } catch (err) {
            waiting.current.delete(enrollmentId);
            setTaps((p) => { const n = new Map(p); n.delete(enrollmentId); return n; });
            addToast(errWords(err) ?? "That didn't go through. Try again.", null, '', { variant: 'error' });
            reload();
            return;
        }
        const next = waiting.current.get(enrollmentId) ?? null;
        if (next !== null) {
            waiting.current.set(enrollmentId, null);
            return send(enrollmentId, next);
        }
        waiting.current.delete(enrollmentId);
        setTaps((p) => { const t = p.get(enrollmentId); return t ? new Map(p).set(enrollmentId, { ...t, saved: true }) : p; });
        reload();
    };
    const mark = (line: AcademyRosterLine, attendance: AcademyAttendance): void => {
        const id = line.enrollmentId;
        setTaps((p) => new Map(p).set(id, { mark: attendance, saved: false }));
        if (waiting.current.has(id)) { waiting.current.set(id, attendance); return; }
        waiting.current.set(id, null);
        void send(id, attendance);
    };
    const pending = useMemo(() => new Map([...taps].map(([id, t]) => [id, t.mark] as const)), [taps]);
    const shown = (line: AcademyRosterLine): AcademyAttendance | null => pending.get(line.enrollmentId) ?? line.attendance;
    return { pending, mark, shown };
}
