import React, { useState } from 'react';
import ActionButton from '../../shared/ui/surface/ActionButton';
import Field, { TextInput } from '../../shared/ui/surface/Field';
import SaveLine from '../../shared/ui/surface/SaveLine';
import { useFieldSave } from '../../shared/ui/surface/useFieldSave';
import { TOOL_BUTTON, TOOL_FIELD } from './LogisticsFrame';

/** The row editor's box (the Warehouse catalogue's price and link editors). */
export const ROW_EDITOR = 'lg-rise mt-2 flex flex-col gap-3 rounded-[11px] border border-line bg-well/40 px-4 py-3.5';

export type RowNumberParse = (text: string) => { ok: true; value: number | null } | { ok: false };

export interface RowNumberEditorProps {
    /** The group's name: "Level of Quantanium", "Price of Agricium". */
    name: string;
    /** The field's label: "Keep at least (SCU)", "aUEC per SCU". */
    label: string;
    /** The row's id: another row's editor starts clean. */
    record: string | number;
    /** The value as read (null: none set). */
    value: number | null;
    /** The text a value is shown as ("1,000"). */
    format: (n: number) => string;
    /** The text as a value; empty is none (null). */
    parse: RowNumberParse;
    /** Said under the field while the text does not parse. */
    invalidWords: string;
    /** One write; the server's words come back on a refusal. */
    send: (value: number | null) => Promise<unknown>;
    /** The read again, after a write landed. */
    onSaved: () => void;
    /** The way to none ("No level", "Clear"), offered while one is set. */
    clearLabel: string;
    hint?: React.ReactNode;
    placeholder?: string;
    /** Under the field: what it may offer to save at once (the catalogue's price: "Use it"). */
    footer?: (save: (value: number) => void) => React.ReactNode;
    onClose: () => void;
    testId?: string;
    inputTestId?: string;
}

/**
 * A number on Enter or leaving it, once it parses); one number of a row edited in the opened row, never a dialog with Save.
 * A Warehouse line's level, a kit level, a catalogue price. Its `SaveLine` says Saving, Saved, or Not saved in the server's
 * words with Try again; the way to none is its own button; Close folds it (what waits still goes). No toast.
 */
export default function RowNumberEditor({
    name, label, record, value, format, parse, invalidWords, send, onSaved, clearLabel, hint, placeholder, footer, onClose, testId, inputTestId,
}: RowNumberEditorProps) {
    const shown = (v: number | null) => (v === null ? '' : format(v));
    const [text, setText] = useState(() => shown(value));
    const [seen, setSeen] = useState(value);
    const [typing, setTyping] = useState(false);
    const [bad, setBad] = useState(false);
    // The value last sent from this row until its read arrives (undefined: none); one typed back to the read before that read
    // lands still goes.
    const [sent, setSent] = useState<number | null | undefined>(undefined);
    const save = useFieldSave<number | null>(async (v) => {
        const res = await send(v);
        onSaved();
        return res;
    }, { record });

    if (value !== seen) {
        // A new read shows unless something typed here is not saved yet.
        setSeen(value);
        // The read of the value last sent: the read is the server's again.
        if (value === sent) setSent(undefined);
        if (!save.held && !typing) setText(shown(value));
    }

    // A value goes unless it is the read; one typed back to a read that predates the last save goes too (the correction). The
    // box opens focused, so Close leaves it: only focused and left, it sends nothing.
    const changed = (v: number | null, typed: boolean) => v !== value || (typed && sent !== undefined && sent !== v);
    const type = (t: string) => {
        setText(t);
        setBad(false);
        setTyping(true);
        const p = parse(t);
        if (p.ok && changed(p.value, true)) save.hold(p.value);
        else save.drop();
    };
    const commit = () => {
        const p = parse(text);
        if (!p.ok) { setBad(true); return; }
        setBad(false);
        setTyping(false);
        if (changed(p.value, typing) || save.held) { setSent(p.value); save.commit(p.value); }
    };
    const put = (v: number | null) => {
        setText(shown(v));
        setBad(false);
        setTyping(false);
        setSent(v);
        save.commit(v);
    };

    return (
        <div className={ROW_EDITOR} role="group" aria-label={name} data-testid={testId}>
            <div className="flex flex-wrap items-end gap-3">
                <div className="w-48 max-w-full">
                    <Field label={label} hint={hint} error={bad ? invalidWords : undefined}>
                        <TextInput
                            inputMode="numeric"
                            autoComplete="off"
                            value={text}
                            placeholder={placeholder}
                            onChange={(e) => type(e.target.value)}
                            onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); commit(); } }}
                            onBlur={commit}
                            autoFocus
                            className={TOOL_FIELD}
                            data-testid={inputTestId}
                        />
                    </Field>
                </div>
                {value !== null && <ActionButton variant="ghost" size="sm" onClick={() => put(null)} className={TOOL_BUTTON}>{clearLabel}</ActionButton>}
                <ActionButton variant="ghost" size="sm" onClick={onClose} className={TOOL_BUTTON}>Close</ActionButton>
            </div>
            <SaveLine state={save.state} onRetry={save.retry} />
            {footer?.((v) => put(v))}
        </div>
    );
}
