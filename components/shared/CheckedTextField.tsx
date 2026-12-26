import React, { useState } from 'react';
import { Field, TextArea, TextInput } from './ui';
import SaveLine from './ui/surface/SaveLine';
import { useFieldSave } from './ui/surface/useFieldSave';

/** A field's text as what it sends, or why it cannot be sent (said under it; nothing goes). */
export type TextCheck = (text: string) => { value: string; problem: string | null };

/**
 * One short text of a record that saves itself; a pause, Enter or leaving it, once it passes its `check` (its words under
 * the field otherwise, and nothing is sent; a required name, a handle's shape). `SaveLine` beside it; a new read shows
 * unless something typed here is not saved yet. The kit's `AutoField` with a check before the call.
 */
export default function CheckedTextField({ id, label, record, value, check, send, hint, area, placeholder, mono, list, sendOn = 'pause', maxLength, required }: {
    id: string;
    label: string;
    record: string | number;
    value: string;
    check: TextCheck;
    send: (v: string) => Promise<unknown>;
    hint?: (text: string) => React.ReactNode;
    area?: boolean;
    placeholder?: string;
    mono?: boolean;
    /** A datalist's id, for suggestions. */
    list?: string;
    /**
     * `pause` (the default) sends after the pause; `leave` only on Enter or leaving the field (or as it unmounts), and says
     * its problem only then: a value that is wrong until it is whole (a link).
     */
    sendOn?: 'pause' | 'leave';
    maxLength?: number;
    required?: boolean;
}) {
    const [text, setText] = useState(value);
    const [seen, setSeen] = useState(value);
    const [problem, setProblem] = useState<string | null>(null);
    const save = useFieldSave<string>((v) => send(v), { record });
    if (value !== seen) {
        setSeen(value);
        if (!save.held && check(text).value !== value) setText(value);
    }
    const type = (t: string) => {
        setText(t);
        const c = check(t);
        setProblem(sendOn === 'leave' ? null : c.problem);
        // A value that passes always goes, even one equal to the read (as the kit's AutoField): typed back while another
        // value saves, it is the correction, and the read in flight would otherwise put the value typed away from back.
        if (c.problem) save.drop();
        else if (sendOn === 'leave') save.hold(c.value);
        else save.change(c.value);
    };
    const leave = () => {
        if (sendOn === 'leave') setProblem(check(text).problem);
        save.flush();
    };
    const control = area
        ? <TextArea value={text} rows={2} placeholder={placeholder} maxLength={maxLength} onChange={(e) => type(e.target.value)} onBlur={leave} />
        : (
            <TextInput
                value={text}
                placeholder={placeholder}
                autoComplete="off"
                list={list}
                maxLength={maxLength}
                spellCheck={mono ? false : undefined}
                className={mono ? 'font-mono' : undefined}
                onChange={(e) => type(e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); leave(); } }}
                onBlur={leave}
            />
        );
    return (
        <Field label={label} id={id} hint={hint?.(text)} error={problem ?? undefined} required={required}>
            {control}
            <SaveLine state={save.state} onRetry={save.retry} />
        </Field>
    );
}
