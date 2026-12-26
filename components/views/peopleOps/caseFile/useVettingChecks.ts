import { useCallback, useEffect, useRef, useState } from 'react';
import { answerDataOf, wordsOf } from '../peopleOpsClient';
import {
    landVettingRecord, vettingAfterSave, vettingChanges,
    type CheckState, type VettingChanges, type VettingCheckKey, type VettingForm, type VettingRead,
} from './vettingChecksModel';

/**
 * A vetting case's checks, read and held for the file (VettingChecks draws them). Held by the file, not the list, so a stage
 * move that redraws the steps keeps what was typed and reads nothing again. Reads hr:get_application_data only while enabled
 * (a vetting case, a caseworker viewer), again when the case is decided; saves only what changed, with `base`.
 */

export const VETTING_UNREAD_WORDS = "The vetting record couldn't be read.";

export interface VettingChecksInput {
    caseId: string;
    /** The case is decided: the stored checks, read-only. */
    decided: boolean;
    /** The viewer may write to the case (caseAccess canWrite): Save progress. */
    canWrite: boolean;
    act: (action: string, payload: Record<string, unknown>) => Promise<unknown>;
    /** Off: nothing is read (another kind of case, or a viewer who is not a caseworker). */
    enabled: boolean;
    onSaved?: () => void;
}

type Answer = { state: 'reading' } | { state: 'failed' } | { state: 'read'; read: VettingRead };

export interface VettingChecksState {
    answer: Answer;
    /** What the list draws: the form while it may be written, else the record as read (never edits that were not saved). */
    view: VettingForm | null;
    editable: boolean;
    changes: VettingChanges | null;
    saving: boolean;
    refusal: string | null;
    save: () => void;
    retry: () => void;
    setCheck: (key: VettingCheckKey, state: CheckState) => void;
    setComment: (key: VettingCheckKey, words: string) => void;
}

/** The vetting record's read and the checks' form, held by the file across the steps' redraws. */
export function useVettingChecks({ caseId, decided, canWrite, act, enabled, onSaved }: VettingChecksInput): VettingChecksState {
    const [answer, setAnswer] = useState<Answer>({ state: 'reading' });
    const [form, setForm] = useState<VettingForm | null>(null);
    const [nonce, setNonce] = useState(0);
    const [saving, setSaving] = useState(false);
    const [refusal, setRefusal] = useState<string | null>(null);
    const savingRef = useRef(false);

    useEffect(() => {
        if (!enabled) return undefined;
        let live = true;
        (async () => act('hr:get_application_data', { applicationId: caseId }))().then(
            (stored) => {
                if (!live) return;
                const read = landVettingRecord(answerDataOf(stored));
                setAnswer({ state: 'read', read });
                setForm(read.shown);
            },
            () => { if (live) setAnswer({ state: 'failed' }); },
        );
        return () => { live = false; };
    }, [enabled, act, caseId, nonce, decided]);
    const retry = useCallback(() => { setAnswer({ state: 'reading' }); setNonce((n) => n + 1); }, []);

    const editable = enabled && !decided && canWrite && answer.state === 'read';
    // A list that stops being writable (decided, or the viewer's write lifted) drops its unsaved edits.
    const [wasEditable, setWasEditable] = useState(editable);
    if (wasEditable !== editable) {
        setWasEditable(editable);
        if (!editable && answer.state === 'read') setForm(answer.read.shown);
    }
    const changes = answer.state === 'read' && form ? vettingChanges(answer.read.shown, form) : null;
    const view = answer.state !== 'read' ? null : editable && form ? form : answer.read.shown;
    const save = () => {
        if (answer.state !== 'read' || !changes || savingRef.current) return;
        savingRef.current = true;
        setSaving(true);
        setRefusal(null);
        const read = answer.read;
        act('hr:update_application_data', { id: caseId, data: changes, base: read.base }).then(
            () => { setAnswer({ state: 'read', read: vettingAfterSave(read, changes) }); onSaved?.(); },
            (err: unknown) => setRefusal(wordsOf(err, "Your changes couldn't be saved. Try again.")),
        ).finally(() => { savingRef.current = false; setSaving(false); });
    };
    const setCheck = useCallback((key: VettingCheckKey, state: CheckState) => setForm((f) => (f ? { ...f, checks: { ...f.checks, [key]: state } } : f)), []);
    const setComment = useCallback((key: VettingCheckKey, words: string) => setForm((f) => (f ? { ...f, comments: { ...f.comments, [key]: words } } : f)), []);
    return { answer, view, editable, changes, saving, refusal, save, retry, setCheck, setComment };
}
