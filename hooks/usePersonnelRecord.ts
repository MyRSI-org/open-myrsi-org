import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useMemberUpdates } from '../contexts/DataCoreContext';
import { useMembers } from '../contexts/MembersContext';
import type { PersonnelRecord, User } from '../types';
import { fetchPersonnelRecord, isRecordId, takePrimedPersonnelRecord } from './personnelRecordPrime';

/**
 * One member's file, read on open.
 *
 * `personnel_record` is a detail read: it is fetched when a record opens and kept in this hook,
 * never cached in a context and never part of a bundle. The server answers ONE 404 for a member
 * who is missing, in another org, departed or a Client, so this hook has one word for all four
 * (`notFound`) and never guesses which it was.
 *
 * Realtime: no new event. The record is read again on an id-ful `user_update { userId }` naming its subject (DataCoreContext `useMemberUpdates`, the relay cooldown behind
 * it), on a write this tab made about the member whose server path emits nothing (`touchMember`: a conduct entry, your specialisations), after a bulk `user_update` once the
 * member's own roster row moved (`rosterFingerprint`), once the rank on that row is renamed or given a new insignia (`RankFace`), and on an explicit `retry` (a failed load,
 * a save on this page). Never on a roster refresh alone: a `main` refetch replaces every roster row, and re-running the record's dozen reads for each one was work nobody
 * asked for. A departed member's `deleted: true` update reads it again, which answers the one 404, and the record closes. A background read keeps what is on screen until the
 * answer lands (no skeleton flash); a retry after a failure shows the skeleton again.
 *
 * The first read (number 0) takes the read a press started for this member, if one is held (personnelRecordPrime.ts: started at
 * the press beside the record's code, one answer, 10 s at most, dropped by a change heard first). Every later read is its own.
 */

export type PersonnelRecordStatus = 'loading' | 'ready' | 'notFound' | 'error';

export interface PersonnelRecordState {
    status: PersonnelRecordStatus;
    record: PersonnelRecord | null;
    /** Read the record again (a failed load, or after a write on this page). Returns that read's number (`seq`). */
    retry: () => number;
    /**
     * The number of the read `record` came from; each read asked for has a higher one. A screen holding a save until a read
     * started after it lands compares it with what `retry` returned (a read started earlier can land later).
     */
    seq: number;
}

interface Settled {
    /** The request this answer belongs to (`${userId}#${nonce}`). */
    key: string;
    /** Its nonce: the read's number. */
    seq: number;
    userId: number;
    status: Exclude<PersonnelRecordStatus, 'loading'>;
    record: PersonnelRecord | null;
}

/**
 * What a bulk change can move on the subject's roster row: rank, unit, role, positions, callsign.
 * Compared by value, so a `main` refetch that hands back new objects with the same values moves
 * nothing. `null` when the member is not on this viewer's roster.
 */
export function rosterFingerprint(row: User | undefined): string | null {
    if (!row) return null;
    return JSON.stringify([
        row.rank?.id ?? null, row.unit?.id ?? null, row.roleId ?? null,
        (row.positions ?? []).map((p) => p.id), row.callsign ?? null,
    ]);
}

/**
 * The rank the row wears, name and image. A rank renamed or given a new insignia names no member (`reference_update`), so it
 * shows as the same rank with another face on the roster row: the record then reads again for it.
 */
interface RankFace { id: number | null; look: string }
const rankFaceOf = (row: User | undefined): RankFace | null => (row ? { id: row.rank?.id ?? null, look: JSON.stringify([row.rank?.name, row.rank?.iconUrl]) } : null);
const faceChanged = (was: RankFace | null, is: RankFace | null): boolean => was !== null && is !== null && was.id === is.id && was.look !== is.look;

/**
 * Per read: the fingerprint and the rank's face when it was asked for, and whether a bulk `user_update` has arrived
 * since. A read issued after the bulk arrived already sees what the bulk wrote (the server emits
 * after the write), so a new read clears the flag.
 */
interface BulkWatch { key: string; fingerprint: string | null; face: RankFace | null; bulk: boolean }

/**
 * @param userId the subject.
 * @param enabled false defers the read (a tab that does not need it yet); what was read stays.
 */
export function usePersonnelRecord(userId: number, enabled = true): PersonnelRecordState {
    const { allUsers } = useMembers();
    const [nonce, setNonce] = useState(0);
    const [settled, setSettled] = useState<Settled | null>(null);
    // Every read asked for takes the next number, so a read's number says which came later.
    const asked = useRef(0);
    const retry = useCallback(() => {
        asked.current += 1;
        setNonce(asked.current);
        return asked.current;
    }, []);
    const key = `${userId}#${nonce}`;

    // Fold 2: a bulk update names nobody. After one, the record reads again when its member's roster
    // row, as the `main` refetch brings it back, differs from the row when the record was last asked
    // for (either order: the refetch may land before the event, as it does in the tab that made the
    // change). Previous-value sync during render: no effect, no extra paint.
    const row = useMemo(() => allUsers.find((u) => u.id === userId), [allUsers, userId]);
    const fingerprint = useMemo(() => rosterFingerprint(row), [row]);
    const face = useMemo(() => rankFaceOf(row), [row]);
    const [watch, setWatch] = useState<BulkWatch>({ key, fingerprint, face, bulk: false });
    if (watch.key !== key) {
        setWatch({ key, fingerprint, face, bulk: false });
    } else if (watch.fingerprint === null && fingerprint !== null && !watch.bulk) {
        // The roster arrived after the read was asked for (a cold open): its row is the baseline,
        // not a move.
        setWatch({ ...watch, fingerprint, face });
    } else if ((watch.bulk && watch.fingerprint !== fingerprint) || faceChanged(watch.face, face)) {
        setWatch({ ...watch, face, bulk: false });
        // The next number past every one handed out (an updater: never a ref read in render).
        setNonce((n) => {
            const next = Math.max(n, asked.current) + 1;
            asked.current = next;
            return next;
        });
    }
    const onBulk = useCallback(() => setWatch((w) => (w.bulk ? w : { ...w, bulk: true })), []);

    // The realtime signals: a user_update that names this member (or a write this tab made about
    // them), and a bulk one, above.
    useMemberUpdates(isRecordId(userId) ? userId : null, retry, onBulk);

    useEffect(() => {
        if (!enabled) return;
        const controller = new AbortController();
        // Only the first read takes a started one: a retry, a realtime re-read or a bulk move always reads afresh.
        const started = nonce === 0 ? takePrimedPersonnelRecord(userId) : null;
        (started ?? fetchPersonnelRecord(userId, controller.signal)).then(
            (record) => {
                if (!controller.signal.aborted) setSettled({ key, seq: nonce, userId, status: record ? 'ready' : 'notFound', record });
            },
            () => {
                if (!controller.signal.aborted) setSettled({ key, seq: nonce, userId, status: 'error', record: null });
            },
        );
        return () => controller.abort();
    }, [enabled, key, userId, nonce]);

    if (!settled || settled.userId !== userId) return { status: 'loading', record: null, retry, seq: -1 };
    // A read in flight for this member: keep the answer on screen, except a failure, whose retry
    // shows the skeleton so the reader sees it is trying again.
    if (settled.key !== key && settled.status === 'error') return { status: 'loading', record: null, retry, seq: -1 };
    return { status: settled.status, record: settled.record, retry, seq: settled.seq };
}
