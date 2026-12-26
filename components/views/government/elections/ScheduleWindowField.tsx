import React, { useState } from 'react';
import { Field, TextInput } from '../../../shared/ui';
import SaveLine from '../../../shared/ui/surface/SaveLine';
import { useFieldSave } from '../../../shared/ui/surface/useFieldSave';
import { fromLocalDatetimeValue, toLocalDatetimeValue } from '../../../../lib/time';
import { WINDOW_LABELS, scheduleProblems, type WindowKey, type WindowValues } from '../electionView';

export interface ScheduleWindowFieldProps {
    electionId: number;
    windowKey: WindowKey;
    /** The four windows as read (ISO, or null for a step that waits for a person). */
    stored: WindowValues;
    /** This is the window a flagged election's clock acts on next: a new time here clears the flag. */
    clearsFlag?: boolean;
    /** One window's write (ISO, or null to clear it). Throws with the server's words on a refusal. */
    send: (key: WindowKey, iso: string | null) => Promise<unknown>;
    /** The clock "in the future" is judged by (tests pass their own). */
    clock?: () => number;
}

const CLEAR = 'flex-none size-[42px] rounded-lg border border-line bg-ghost text-dim hover:text-ink hover:border-line-strong transition-[color,border-color] duration-150 outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-line';

const sameInstant = (a: string | null | undefined, b: string | null | undefined): boolean => {
    if (!a || !b) return !a && !b;
    return Date.parse(a) === Date.parse(b);
};

/**
 * One election window that saves itself (the save model's number rule): a time sends on Enter or leaving the box, once it
 * is whole and the schedule allows it (in the future, in order with the windows as read); Clear sends at once, and so does
 * a box emptied by keyboard as it is left (one left half-typed gets the stored time back). Clear is drawn while the record
 * holds a time. A time the schedule refuses stays in the box with the reason and is never sent. Each window is its own
 * write: only the window moved goes, and the server checks it again.
 */
export default function ScheduleWindowField({ electionId, windowKey, stored, clearsFlag = false, send, clock = Date.now }: ScheduleWindowFieldProps) {
    const label = WINDOW_LABELS[windowKey];
    const read = stored[windowKey] ?? null;
    const [draft, setDraft] = useState(() => toLocalDatetimeValue(read));
    const [seen, setSeen] = useState(read);
    const [problem, setProblem] = useState<string | null>(null);
    const save = useFieldSave<string | null>((iso) => send(windowKey, iso), { record: `${electionId}:${windowKey}` });
    if (read !== seen) {
        // A new read shows unless a time typed here is not yet saved.
        setSeen(read);
        if (!save.held) { setDraft(toLocalDatetimeValue(read)); setProblem(null); }
    }

    const judge = (local: string): { iso: string | null; words: string | null } => {
        const iso = fromLocalDatetimeValue(local);
        const found = scheduleProblems({ ...stored, [windowKey]: iso }, new Set([windowKey]), clock());
        return { iso, words: found[windowKey] ?? null };
    };

    const type = (local: string) => {
        setDraft(local);
        const { iso, words } = judge(local);
        setProblem(null);
        // A half-typed time reads as empty: nothing waits until the box holds a whole one.
        if (local === '' || words || sameInstant(iso, read)) { save.drop(); return; }
        save.hold(iso);
    };

    const clear = () => {
        setDraft('');
        setProblem(null);
        save.commit(null);
    };

    const leave = (box: HTMLInputElement) => {
        if (draft === '') {
            // Left half-typed (the browser reads the box as empty but bad): the stored time comes back. Emptied by keyboard:
            // the window clears, as Clear does.
            if (box.validity?.badInput) { setDraft(toLocalDatetimeValue(read)); setProblem(null); return; }
            if (read !== null) clear();
            return;
        }
        const { words } = judge(draft);
        if (words) { setProblem(words); return; }
        save.flush();
    };

    return (
        <Field label={label} error={problem ?? undefined} hint={clearsFlag && !problem ? 'Set a new time to clear the flag.' : undefined}>
            <div className="flex items-stretch gap-2">
                <TextInput
                    type="datetime-local"
                    value={draft}
                    onChange={(e) => type(e.target.value)}
                    onBlur={(e) => leave(e.currentTarget)}
                    onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); leave(e.currentTarget); } }}
                    className="min-w-0"
                    data-window={windowKey}
                />
                {(draft !== '' || read !== null) && (
                    <button type="button" onClick={clear} aria-label={`Clear ${label.toLowerCase()}`} className={CLEAR}>
                        <i className="fa-solid fa-xmark text-[12px]" aria-hidden="true" />
                    </button>
                )}
            </div>
            <SaveLine state={save.state} onRetry={save.retry} />
        </Field>
    );
}
