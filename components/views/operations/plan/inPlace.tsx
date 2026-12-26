import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ActionButton, Field, Select } from '../../../shared/ui';
import SaveLine from '../../../shared/ui/surface/SaveLine';
import { useFieldSave, type FieldSend } from '../../../shared/ui/surface/useFieldSave';
import { holdOpenLinkField } from '../../../../lib/support/drawnRelation';
import { WikiLinkTextArea } from '../../wiki/editor/WikiLinkTextField';

/** A refusal said where the act was made, in the server's words. */
export function RowRefusal({ words, className = '' }: { words?: string | null; className?: string }) {
    if (!words) return null;
    return (
        <p role="alert" className={`flex items-start gap-1.5 text-[12px] text-risk ${className}`}>
            <i className="fa-solid fa-circle-exclamation mt-[3px] text-[10px]" aria-hidden="true" />
            <span className="min-w-0 wrap-break-word">{words}</span>
        </p>
    );
}

/**
 * A choice that saves as it is chosen: the pick shows at once and stays while its save is out or refused; a new read shows once
 * nothing waits. Its line under it.
 */
export function PickField({ label, record, value, options, send, hint, className }: {
    label: string;
    record: string | number;
    value: string;
    options: ReadonlyArray<{ value: string; label: string }>;
    send: FieldSend<string>;
    hint?: React.ReactNode;
    className?: string;
}) {
    const save = useFieldSave<string>(send, { record });
    const [shown, setShown] = useState(value);
    const [seen, setSeen] = useState({ record, value });
    if (seen.record !== record) {
        setSeen({ record, value });
        setShown(value);
    } else if (seen.value !== value) {
        setSeen({ record, value });
        if (!save.held) setShown(value);
    }
    return (
        <Field label={label} hint={hint} className={className}>
            <Select value={shown} onChange={(e) => { setShown(e.target.value); save.commit(e.target.value); }}>
                {options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
            </Select>
            <SaveLine state={save.state} onRetry={save.retry} />
        </Field>
    );
}

/**
 * One text of the order open in its section: it saves on a pause, on leaving it, or as it closes. A required text left empty
 * sends nothing and says so. Done closes it once what was typed is saved; a refused save keeps it open with the server's words
 * and Try again. `[[` links as the dialog did, and the box holds the link field open while it shows. Text a tool brings in (the
 * debrief's Draft with AI) is held, never sent on a pause: Done sends it, and Undo the draft puts back what the box held before
 * it, so a person's own words are never replaced unseen.
 */
export function OrderTextEditor({ record, label, value, maxLength, required = false, links = false, hint, consequence, send, onDone, onReload, tools, rows = 5, className }: {
    record: string;
    label: string;
    value: string;
    maxLength: number;
    required?: boolean;
    links?: boolean;
    hint?: string;
    consequence?: string;
    send: (text: string) => Promise<unknown>;
    /** Closes the editor, with the text as saved (painted until the read brings it). */
    onDone: (saved: string) => void;
    onReload?: () => void;
    /**
     * Controls beside the save line that bring text into the box (the debrief's Draft with AI): what they bring is held until Done
     * (or typed over), with Undo the draft beside it.
     */
    tools?: (bring: (text: string) => void) => React.ReactNode;
    rows?: number;
    className?: string;
}) {
    const [draft, setDraft] = useState(value);
    const [missing, setMissing] = useState<string | null>(null);
    const [closing, setClosing] = useState(false);
    const save = useFieldSave<string>((text) => send(text), { record });
    const fieldRef = useRef<HTMLTextAreaElement>(null);
    // What the box held before a tool's text came in, and whether that was still unsaved, while the tool's text waits for Done.
    const [before, setBefore] = useState<{ text: string; unsaved: boolean } | null>(null);
    // Closed over a tool's text not yet taken (the tab left): the box's own unsaved words go, the tool's never. A layout cleanup,
    // so it runs before the field's own unmount send.
    const beforeRef = useRef(before);
    useLayoutEffect(() => { beforeRef.current = before; });
    const { drop: dropHeld, commit: commitNow } = save;
    useLayoutEffect(() => () => {
        const was = beforeRef.current;
        if (!was) return;
        if (was.unsaved) commitNow(was.text.trim()); else dropHeld();
    }, [dropHeld, commitNow]);
    useEffect(() => holdOpenLinkField(), []);
    useEffect(() => { fieldRef.current?.focus(); }, []);
    const lost = save.state.status === 'failed' || save.state.status === 'stale';
    // Done waits for what was typed to land; a refusal keeps the box open with its words.
    useEffect(() => {
        if (closing && !save.held && !lost) onDone(draft.trim());
    }, [closing, save.held, lost, draft, onDone]);
    const type = (next: string) => {
        setDraft(next);
        setClosing(false);
        setBefore(null);
        if (required && !next.trim()) {
            save.drop();
            setMissing(`Write the ${label.toLowerCase()} first.`);
            return;
        }
        setMissing(null);
        save.change(next.trim());
    };
    // A tool's text: shown in the box and held (not sent on a pause or on leaving the box) until Done, or until it is typed over.
    const bring = (next: string) => {
        if (!next.trim()) return;
        setBefore((was) => was ?? { text: draft, unsaved: save.held });
        setDraft(next);
        setClosing(false);
        setMissing(null);
        // A typed value queued behind a write in flight is withdrawn first (it is `before`, written back by Undo or leaving):
        // only Done sends the tool's text, never a queued resend of the box.
        save.drop();
        save.hold(next.trim());
    };
    // The way back: the box's own text again. Unsaved typing goes on as typed; a saved text needs no write at all.
    const undoBrought = () => {
        if (!before) return;
        setDraft(before.text);
        setBefore(null);
        if (before.unsaved) save.change(before.text.trim());
        else save.reset();
    };
    const done = () => {
        if (missing) { fieldRef.current?.focus(); return; }
        setBefore(null);
        save.flush();
        setClosing(true);
    };
    return (
        <div className="flex flex-col gap-2" data-testid="order-text-editor">
            <Field label={label} hint={hint ?? `${draft.length.toLocaleString('en-GB')} of ${maxLength.toLocaleString('en-GB')} characters`} error={missing} required={required}>
                <WikiLinkTextArea ref={fieldRef} value={draft} onValueChange={type} onBlur={() => { if (!missing && !before) save.flush(); }} links={links} maxLength={maxLength} rows={rows} className={className} />
            </Field>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
                <SaveLine state={save.state} onRetry={save.retry} onReload={onReload ? () => { save.reset(); setBefore(null); setDraft(value); onReload(); } : undefined} />
                {tools?.(bring)}
                {before && <ActionButton size="sm" variant="ghost" onClick={undoBrought}>Undo the draft</ActionButton>}
                {consequence && <span className="text-[12px] text-dim">{consequence}</span>}
                <span className="flex-1" aria-hidden="true" />
                <ActionButton size="sm" variant="ghost" onClick={done}>Done</ActionButton>
            </div>
        </div>
    );
}
