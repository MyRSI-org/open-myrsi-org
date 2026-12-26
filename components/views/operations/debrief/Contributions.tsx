import React, { useState } from 'react';
import type { AAREntry, HydratedOperation } from '../../../../types';
import { useOperations } from '../../../../contexts/OperationsContext';
import { useAuth } from '../../../../contexts/AuthContext';
import { useMembers } from '../../../../contexts/MembersContext';
import { useNotification } from '../../../../contexts/NotificationContext';
import ActionButton from '../../../shared/ui/surface/ActionButton';
import Field, { TextArea } from '../../../shared/ui/surface/Field';
import { OPERATION_TEXT_LIMITS } from '../../../../lib/operations/phase';
import { DebriefPanel } from './debriefParts';
import { canRemoveEntry, contributedWords, observationsOf, type DebriefAbilities } from './debriefModel';
import { announceDetailChanged, refusalWords } from './debriefClient';
import CouldntLoad from '../CouldntLoad';

/**
 * Contributions: anyone who can see the operation adds an observation until the debrief locks; its
 * author or the staff take one back. Two have."); the count is said only when there is one: the
 * entries' read cannot tell "none" from "not read", so "nobody has" is never claimed.
 */
export default function Contributions({ operation, abilities, readOnly }: {
    operation: HydratedOperation;
    abilities: DebriefAbilities;
    readOnly: boolean;
}) {
    const { addContribution, deleteContribution } = useOperations();
    const { currentUser } = useAuth();
    const { memberById } = useMembers();
    const { addToast } = useNotification();
    const [writing, setWriting] = useState(false);
    const [text, setText] = useState('');
    const [error, setError] = useState<string | null>(null);
    const [busy, setBusy] = useState<number | 'new' | null>(null);

    // The entries could not be read — no list, no count, nothing added over an unknown list. Said.
    if (operation.aarEntriesUnavailable) {
        return (
            <DebriefPanel title="Contributions" dense data-testid="debrief-contributions">
                <CouldntLoad what="the contributions" operationId={operation.id} />
            </DebriefPanel>
        );
    }

    const items = observationsOf(operation);
    const viewerId = currentUser?.id ?? null;
    const nameOf = (e: AAREntry): string => memberById.get(e.authorId)?.name ?? e.author?.name ?? 'A former member';

    const lead = abilities.locked
        ? 'The debrief is locked: no more can be added.'
        : 'Any participant can add an observation until the debrief locks.';
    const count = contributedWords(items.length);

    const add = async (e: React.FormEvent) => {
        e.preventDefault();
        const content = text.trim();
        if (!content || busy !== null) return;
        setBusy('new');
        setError(null);
        try {
            await addContribution(operation.id, { category: 'observation', content });
            announceDetailChanged(operation.id);
            setText('');
            setWriting(false);
        } catch (err) {
            setError(refusalWords(err));
        } finally {
            setBusy(null);
        }
    };

    const remove = async (entry: AAREntry) => {
        if (busy !== null) return;
        setBusy(entry.id);
        try {
            await deleteContribution(operation.id, entry.id);
            announceDetailChanged(operation.id);
        } catch (err) {
            addToast('Not removed', null, '', { variant: 'error', description: refusalWords(err) });
        } finally {
            setBusy(null);
        }
    };

    return (
        <DebriefPanel title="Contributions" dense data-testid="debrief-contributions">
            <p className="text-[11.5px] leading-[1.55] text-mute text-pretty" data-testid="contributions-lead">
                {lead}{count ? ` ${count}` : ''}
            </p>
            {items.length > 0 && (
                <ul className="mt-[13px] flex flex-col gap-2.5">
                    {items.map((e) => (
                        <li key={e.id} className="border-l-2 border-line pl-[11px] motion-safe:transition-opacity duration-200 starting:opacity-0" data-testid={`contribution-${e.id}`}>
                            <p className="text-[12px] leading-[1.55] text-ink-2 whitespace-pre-wrap break-words">“{e.content}”</p>
                            <div className="mt-[7px] flex items-center gap-2">
                                <span className="font-mono text-[9.5px] uppercase tracking-[0.08em] text-faint">{nameOf(e)}</span>
                                {canRemoveEntry(e, viewerId, abilities, readOnly) && (
                                    <button
                                        type="button"
                                        onClick={() => { void remove(e); }}
                                        disabled={busy === e.id}
                                        aria-label={`Remove the observation: ${e.content}`}
                                        title="Remove"
                                        className="-my-1 grid size-6 place-items-center rounded-md text-faint hover:bg-ghost hover:text-ink disabled:opacity-60 outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-accent-line"
                                    >
                                        <i className="fa-solid fa-xmark text-[10px]" aria-hidden="true" />
                                    </button>
                                )}
                            </div>
                        </li>
                    ))}
                </ul>
            )}
            {abilities.contribute && (writing ? (
                <form onSubmit={add} className="mt-[13px] flex flex-col gap-2 motion-safe:transition-opacity duration-150 starting:opacity-0" data-testid="contribution-form">
                    <Field label="Your observation" hint={`${text.length} / ${OPERATION_TEXT_LIMITS.contribution}`} error={error ?? undefined}>
                        <TextArea value={text} onChange={(ev) => setText(ev.target.value)} maxLength={OPERATION_TEXT_LIMITS.contribution} rows={3} autoFocus />
                    </Field>
                    <div className="flex justify-end gap-2">
                        <ActionButton variant="ghost" size="sm" onClick={() => { setWriting(false); setError(null); }}>Cancel</ActionButton>
                        <ActionButton type="submit" size="sm" loading={busy === 'new'} disabled={text.trim() === ''}>Add</ActionButton>
                    </div>
                </form>
            ) : (
                <ActionButton variant="link" className="mt-[13px]" icon={<i className="fa-solid fa-plus" />} onClick={() => setWriting(true)}>
                    Add an observation
                </ActionButton>
            ))}
        </DebriefPanel>
    );
}
