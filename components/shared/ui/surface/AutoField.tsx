import React, { useState } from 'react';
import Field, { TextArea, TextInput } from './Field';
import SaveLine from './SaveLine';
import { useFieldSave, type FieldSend } from './useFieldSave';

interface AutoFieldBase {
    label: string;
    /**
     * Which record the field edits (its id). Handed another record, the field sends what waits to the record it left and
     * shows the new one's read: nothing typed for one record is written to, or shown under, another.
     */
    record: string | number;
    hint?: React.ReactNode;
    required?: boolean;
    /** The compare-and-set token the record was read with. */
    token?: string | null;
    /** The record's read, for Reload after someone else changed it. */
    onReload?: () => void;
    /** The pause before a keystroke sends; 800 ms. */
    delay?: number;
    disabled?: boolean;
    placeholder?: string;
    className?: string;
    /** The control's id, pinned when something outside the field references it (the Field's own otherwise). */
    id?: string;
    /** The clock the saved line counts from (tests pass their own). */
    clock?: () => number;
}

export interface AutoTextFieldProps extends AutoFieldBase {
    /** `text` one line (Enter sends), `area` several. */
    kind?: 'text' | 'area';
    /**
     * The value as read. A new read shows unless something typed is not yet saved, or it is what was typed once trimmed
     * (a saved value comes back trimmed: the space or full stop typed last stays for the next word).
     */
    value: string;
    send: FieldSend<string>;
    /**
     * `pause` (the default) sends after the pause; `leave` only on Enter or leaving the field (or as the row closes), never on
     * a pause: one write per edit, for a value the server carries outside MyRSI (a Discord channel's topic).
     */
    sendOn?: 'pause' | 'leave';
    maxLength?: number;
    rows?: number;
    autoComplete?: string;
}

export interface AutoNumberFieldProps extends AutoFieldBase {
    kind: 'number';
    value: number | null;
    send: FieldSend<number>;
    min?: number;
    max?: number;
    /** Whole numbers only. */
    integer?: boolean;
    /** A number that may be none: an emptied box sends this, on Enter or leaving it as a number does. Without it, nothing. */
    sendNone?: (token: string | undefined) => Promise<unknown>;
}

export type AutoFieldProps = AutoTextFieldProps | AutoNumberFieldProps;

const shown = (v: string | number | null): string => (v === null ? '' : String(v));

const numberWords = (p: AutoFieldProps): string => {
    if (p.kind !== 'number') return '';
    const what = p.integer ? 'a whole number' : 'a number';
    if (p.min !== undefined && p.max !== undefined) return `Enter ${what} from ${p.min} to ${p.max}`;
    if (p.min !== undefined) return `Enter ${what} of ${p.min} or more`;
    if (p.max !== undefined) return `Enter ${what} of ${p.max} or less`;
    return `Enter ${what}`;
};

/**
 * The kit `Field` that saves itself (the save model): text on a pause (or, `sendOn="leave"`, never on one), Enter on one line,
 * or leaving it; a number on Enter or leaving it, once it parses (or as the row closes). Its `SaveLine` sits under the control. No screen wires its own save.
 */
export default function AutoField(props: AutoFieldProps) {
    const { label, record, hint, required, token, onReload, delay, disabled, placeholder, className, clock, id } = props;
    const isNumber = props.kind === 'number';
    const [draft, setDraft] = useState(() => shown(props.value));
    const [seen, setSeen] = useState(props.value);
    const [seenRecord, setSeenRecord] = useState(record);
    const [badNumber, setBadNumber] = useState(false);
    // A number typed and not yet committed, parsed or not: a new read does not replace it.
    const [typing, setTyping] = useState(false);
    // The number last sent for this record until its read arrives: one typed back to the read while that read is still on its
    // way is a correction. Undefined: none on its way (null is a cleared one's).
    const [sentNumber, setSentNumber] = useState<number | null | undefined>(undefined);
    // The two sends differ only in their value's type; the hook carries whichever the field was given (null: a number cleared).
    const sendValue = props.send as FieldSend<string | number>;
    const sendNone = props.kind === 'number' ? props.sendNone : undefined;
    const save = useFieldSave<string | number | null>((v, t) => (v !== null ? sendValue(v, t) : sendNone ? sendNone(t) : Promise.resolve()), { record, delay, token, clock });
    // Text: after the pause, or (`leave`) held until Enter, leaving the field or the row closing.
    const typeText = (text: string) => {
        setDraft(text);
        if (props.kind !== 'number' && props.sendOn === 'leave') save.hold(text);
        else save.change(text);
    };

    if (!Object.is(record, seenRecord)) {
        // Another record: its read shows, whatever was typed for the last one (the hook sends that to the record left).
        setSeenRecord(record);
        setSeen(props.value);
        setDraft(shown(props.value));
        setBadNumber(false);
        setTyping(false);
        setSentNumber(undefined);
    } else if (props.value !== seen) {
        // A new read shows at once unless something typed here has not been saved yet, or it is the text typed here once
        // trimmed: the read after a save of "Medic II " is "Medic II", and the box keeps the space for the next word.
        setSeen(props.value);
        // The read of the number last sent: the read is the server's again, so a later read is never taken for a correction.
        if (props.value === sentNumber) setSentNumber(undefined);
        const typedHere = typeof props.value === 'string' && props.value === draft.trim();
        if (!save.held && !typing && !typedHere) setDraft(shown(props.value));
    }

    const parse = (text: string): number | null => {
        if (!isNumber || text.trim() === '') return null;
        const n = Number(text);
        if (!Number.isFinite(n)) return null;
        if (props.integer && !Number.isInteger(n)) return null;
        if (props.min !== undefined && n < props.min) return null;
        if (props.max !== undefined && n > props.max) return null;
        return n;
    };

    // A number goes unless it is the read. One typed back to a read that predates the last save is the correction and goes too
    // (the read on its way would otherwise put the number typed away from back); a box only focused and left sends nothing.
    const numberChanged = (n: number | null, typed: boolean) => n !== props.value || (typed && sentNumber !== undefined && sentNumber !== n);
    // Off by default: an empty box is a value (none) only on a number given `sendNone`.
    const clears = (text: string) => sendNone !== undefined && text.trim() === '';

    const typeNumber = (text: string) => {
        setDraft(text);
        setBadNumber(false);
        setTyping(true);
        // A number sends on Enter or leaving, never on a pause; held, it also goes if the row closes first.
        const n = parse(text);
        if ((n !== null || clears(text)) && numberChanged(n, true)) save.hold(n);
        else save.drop();
    };

    const commitNumber = () => {
        const n = parse(draft);
        if (n === null && !clears(draft)) { setBadNumber(draft.trim() !== '' || !!required); return; }
        setBadNumber(false);
        setTyping(false);
        if (numberChanged(n, typing) || save.held) { setSentNumber(n); save.commit(n); }
    };

    const reload = () => {
        save.reset();
        setDraft(shown(props.value));
        setBadNumber(false);
        setTyping(false);
        onReload?.();
    };

    const line = <SaveLine state={save.state} onRetry={save.retry} onReload={onReload ? reload : undefined} clock={clock} />;

    let control: React.ReactNode;
    if (props.kind === 'number') {
        control = (
            <TextInput
                type="text"
                inputMode={props.integer ? 'numeric' : 'decimal'}
                autoComplete="off"
                value={draft}
                disabled={disabled}
                placeholder={placeholder}
                onChange={(e) => typeNumber(e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); commitNumber(); } }}
                onBlur={commitNumber}
            />
        );
    } else if (props.kind === 'area') {
        control = (
            <TextArea
                value={draft}
                rows={props.rows ?? 3}
                maxLength={props.maxLength}
                disabled={disabled}
                placeholder={placeholder}
                onChange={(e) => typeText(e.target.value)}
                onBlur={save.flush}
            />
        );
    } else {
        control = (
            <TextInput
                type="text"
                autoComplete={props.autoComplete ?? 'off'}
                value={draft}
                maxLength={props.maxLength}
                disabled={disabled}
                placeholder={placeholder}
                onChange={(e) => typeText(e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); save.flush(); } }}
                onBlur={save.flush}
            />
        );
    }

    return (
        <Field label={label} id={id} hint={hint} required={required} error={badNumber ? numberWords(props) : undefined} className={className}>
            {control}
            {line}
        </Field>
    );
}
