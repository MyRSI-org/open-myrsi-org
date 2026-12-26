import React, { useEffect, useRef, useState } from 'react';
import { ActionButton, Field, Segmented, Switch, TextArea, TextInput } from '../../../shared/ui';
import MemberChip from '../../../shared/ui/surface/MemberChip';
import { TimelineItem } from '../../../shared/ui/surface/Timeline';
import MonoLabel from '../../../shared/ui/surface/MonoLabel';
import { MemberPick, type ChipMember } from '../../../shared/MemberPick';
import { useRosterWindow } from '../../../shared/useRosterWindow';
import { ENTRY_MESSAGE_MAX, entryEditable, linkFromPaste, type CaseEntryView, type CaseFileView as CaseFileData } from './caseFileModel';
import { ENTRY_ICON, editUntil, entryTitle, shortWhen } from './caseLogWords';

/**
 * The case's log, as the procedure draws it: one entry (its icon, title, author, marks, the edit inside its 15 minutes, a
 * linked record) and the composer. Moved out of CaseFileView unchanged in what it does; the composer takes `internalOnly` for
 * an application's log, where nothing reaches the applicant (no Internal switch, every entry is staff's).
 */

export function LogEntry({ e, file, now, selfId, sending, edit, onOpenLink, internalMark = true }: {
    e: CaseEntryView; file: CaseFileData; now: number; selfId: number | null;
    /** Posted or edited and not yet read back: marked as sending, with nothing to edit. */
    sending: boolean;
    /** Saves an edit, painted at once: resolves with the server's words on a refusal, null when it went. */
    edit: (e: CaseEntryView, message: string) => Promise<string | null>;
    onOpenLink?: (link: { source: string; id: string }) => void;
    /** Says "Never shown to the subject" on an internal entry; an application's log says it once, over its composer. */
    internalMark?: boolean;
}) {
    const [editing, setEditing] = useState(false);
    const [text, setText] = useState(e.message);
    const [refusal, setRefusal] = useState<string | null>(null);
    const look = ENTRY_ICON[e.kind ?? ''] ?? ENTRY_ICON.system;
    const editable = !sending && entryEditable(e, selfId, now);
    const withheldName = e.kind === 'statement' && file.complainantWithheld && e.statementBy !== null && e.statementBy === file.complainantUserId;
    // Save shows the new words at once; a refusal opens the entry again with what was typed and the server's words.
    const save = async () => {
        const message = text.trim();
        setEditing(false);
        setRefusal(null);
        const words = await edit(e, message);
        if (words === null) return;
        setText(message);
        setEditing(true);
        setRefusal(words);
    };
    return (
        <TimelineItem
            icon={look.icon} tone={e.internal ? 'warn' : look.tone} highlight={e.kind === 'break_glass'}
            time={sending ? <span role="status" className="text-mute">Sending</span> : shortWhen(e.createdAt)}
            data-entry-kind={e.kind ?? ''} data-entry-internal={e.internal ? '' : undefined} data-entry-locked={editable ? undefined : ''} data-entry-sending={sending ? '' : undefined}
            aside={editable && !editing ? <ActionButton variant="link" size="sm" onClick={() => { setText(e.message); setRefusal(null); setEditing(true); }} data-testid="case-entry-edit">Edit</ActionButton> : undefined}
        >
            <div className="flex min-w-0 flex-col gap-1 py-2">
                <span className="flex flex-wrap items-center gap-2 text-[13px] font-semibold text-ink">
                    {entryTitle(e, file)}
                    {e.authorId !== null && <MemberChip userId={e.authorId} density="inline" shift={null} />}
                    {e.internal && internalMark && <MonoLabel size="xs" tone="warn" weight="bold" className="rounded border border-warn/50 px-1.5 py-0.5">Never shown to the subject</MonoLabel>}
                    {withheldName && <MonoLabel size="xs" tone="risk" weight="bold" className="rounded border border-risk/50 px-1.5 py-0.5">Name withheld from the subject</MonoLabel>}
                    {e.editedAt && <span className="text-[11px] font-normal text-faint">Edited</span>}
                </span>
                {editing ? (
                    <div className="flex flex-col gap-2">
                        <TextArea rows={3} value={text} maxLength={ENTRY_MESSAGE_MAX} onChange={(ev) => setText(ev.target.value)} aria-label="The entry" />
                        <div className="flex gap-2">
                            <ActionButton variant="primary" size="sm" disabled={text.trim() === ''} onClick={() => { void save(); }}>Save</ActionButton>
                            <ActionButton variant="ghost" size="sm" onClick={() => { setEditing(false); setText(e.message); setRefusal(null); }}>Cancel</ActionButton>
                        </div>
                        {refusal && <p role="alert" className="text-[12px] text-risk" data-testid="case-entry-refusal">{refusal}</p>}
                    </div>
                ) : (
                    <p className="whitespace-pre-wrap text-[12.5px] leading-[1.5] text-ink-2">{e.message}</p>
                )}
                {editable && !editing && <span className="text-[11.5px] text-mute" data-testid="case-entry-edit-until">{`You can edit until ${editUntil(e.createdAt)}`}</span>}
                {/* A link with no id names a case this reader may not open: drawn in words, nothing to open (hidden, never greyed). */}
                {e.link && typeof e.link.id === 'string' && onOpenLink && (e.link.source === 'operation' || e.link.source === 'intel_subject' || e.link.source === 'hr_case') && (
                    <span><ActionButton variant="link" size="sm" onClick={() => onOpenLink(e.link as { source: string; id: string })}>Open the record</ActionButton></span>
                )}
            </div>
        </TimelineItem>
    );
}

type ComposerKind = 'note' | 'statement' | 'link';
/** The unsent entry, held by the page above the composer so it outlives the step it sits in. */
export interface ComposerDraft { kind: ComposerKind; internal: boolean; message: string; by: string; linkText: string }

/**
 * The composer. Posting is the act, so it keeps its button; the entry shows on the log at once as sending and the box is
 * free for the next. A refusal puts the words back in the box, as they were sent, with the server's words.
 */
export function Composer({ members, post, internalOnly = false, draft, onDraft }: {
    members: readonly ChipMember[];
    post: (payload: Record<string, unknown>, entry: Pick<CaseEntryView, 'kind' | 'internal' | 'message' | 'statementBy' | 'link'>) => Promise<string | null>;
    /** An application's log: nothing on it reaches the applicant, so every entry is staff's and there is no switch. */
    internalOnly?: boolean;
    /** The page's held draft (starts the form) and where each change is handed back, so the draft outlives this mount. */
    draft?: ComposerDraft;
    onDraft?: (d: ComposerDraft) => void;
}) {
    const [kind, setKind] = useState<ComposerKind>(draft?.kind ?? 'note');
    const [internal, setInternal] = useState(draft?.internal ?? true);
    const [message, setMessage] = useState(draft?.message ?? '');
    const [by, setBy] = useState(draft?.by ?? '');
    const [linkText, setLinkText] = useState(draft?.linkText ?? '');
    useEffect(() => { onDraft?.({ kind, internal, message, by, linkText }); }, [onDraft, kind, internal, message, by, linkText]);
    const [refusal, setRefusal] = useState<string | null>(null);
    // What the form holds now (the box, the kind, the link and who gave the statement), for a refusal landing after the next
    // entry was begun.
    const formRef = useRef<{ message: string; kind: ComposerKind; linkText: string; by: string }>({ message: draft?.message ?? '', kind: draft?.kind ?? 'note', linkText: draft?.linkText ?? '', by: draft?.by ?? '' });
    const link = kind === 'link' ? linkFromPaste(linkText) : null;
    const ready = message.trim() !== '' && (kind !== 'link' || link !== null);
    const roster = useRosterWindow(members.length);
    const pickBy = (v: string) => { formRef.current = { ...formRef.current, by: v }; setBy(v); };
    const submit = async () => {
        if (!ready) return;
        const sent = { kind, internal: internalOnly || internal, message: message.trim(), by, linkText };
        const statementBy = kind === 'statement' && by ? Number(by) : null;
        setRefusal(null);
        formRef.current = { message: '', kind, linkText: '', by: '' };
        setMessage('');
        setLinkText('');
        setBy('');
        const words = await post(
            { kind, message: sent.message, internal: sent.internal, ...(statementBy !== null ? { statementByUserId: statementBy } : {}), ...(link ? { link } : {}) },
            { kind, internal: sent.internal, message: sent.message, statementBy, link },
        );
        if (words === null) return;
        // Back as it was sent, unless something new is being written: a word, a link, a name, or another kind picked.
        const now = formRef.current;
        if (now.message.trim() === '' && now.linkText.trim() === '' && now.by === '' && now.kind === sent.kind) {
            formRef.current = { message: sent.message, kind: sent.kind, linkText: sent.linkText, by: sent.by };
            setKind(sent.kind);
            setInternal(sent.internal);
            setMessage(sent.message);
            setBy(sent.by);
            setLinkText(sent.linkText);
        }
        setRefusal(words);
    };
    return (
        <form className="flex flex-col gap-2 border-t border-line pt-3" onSubmit={(ev) => { ev.preventDefault(); void submit(); }} data-testid="case-composer">
            <Field label="Add to the log" aside={`${message.length.toLocaleString('en-GB')} / ${ENTRY_MESSAGE_MAX.toLocaleString('en-GB')}`}>
                <TextArea rows={2} value={message} maxLength={ENTRY_MESSAGE_MAX} placeholder="Add to the log" onChange={(e) => { formRef.current = { ...formRef.current, message: e.target.value }; setMessage(e.target.value); }} data-testid="case-composer-message" />
            </Field>
            <div className="flex flex-wrap items-center gap-3">
                <Segmented label="Entry" size="sm" options={[{ value: 'note', label: 'Note' }, { value: 'statement', label: 'Statement' }, { value: 'link', label: 'Link' }]} value={kind} onChange={(v) => { formRef.current = { ...formRef.current, kind: v as ComposerKind }; setKind(v as ComposerKind); }} />
                {!internalOnly && <Switch label="Internal" checked={internal} onChange={setInternal} consequence={internal ? 'Never shown to the subject.' : 'Shown to the subject once their response is asked.'} data-testid="case-composer-internal" />}
            </div>
            {kind === 'statement' && (
                <MemberPick
                    label="Statement by" hint="Leave it as yourself when you took it down for nobody in particular." name="case-composer-by" testId="case-composer-by"
                    members={members} mayBeCut={roster.mayBeCut} unread={roster.unread} exclude={[]}
                    value={by === '' ? null : Number(by)} onPick={(id) => pickBy(String(id))} nobody={{ label: 'Nobody named', onPick: () => pickBy('') }}
                />
            )}
            {kind === 'link' && (
                <Field label="The record's link" hint="Paste the address of an operation, an Intelligence subject or another case. It is linked, never copied." error={linkText.trim() !== '' && !link ? "That isn't a link to a record this can point at." : undefined}>
                    <TextInput value={linkText} onChange={(e) => { formRef.current = { ...formRef.current, linkText: e.target.value }; setLinkText(e.target.value); }} data-testid="case-composer-link" />
                </Field>
            )}
            {refusal && <p role="alert" className="text-[12.5px] text-risk" data-testid="case-composer-refusal">{refusal}</p>}
            <div><ActionButton variant="primary" size="sm" type="submit" disabled={!ready} className="max-md:min-h-11" data-testid="case-composer-submit">Add to the log</ActionButton></div>
        </form>
    );
}
