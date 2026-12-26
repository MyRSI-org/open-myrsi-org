import React, { useState } from 'react';
import type { HydratedOperation } from '../../../../types';
import { useOperations } from '../../../../contexts/OperationsContext';
import { useAuth } from '../../../../contexts/AuthContext';
import { useNotification } from '../../../../contexts/NotificationContext';
import ActionButton from '../../../shared/ui/surface/ActionButton';
import MonoLabel from '../../../shared/ui/surface/MonoLabel';
import Field, { TextInput } from '../../../shared/ui/surface/Field';
import { OPERATION_TEXT_LIMITS } from '../../../../lib/operations/phase';
import { DebriefPanel, PickChip, QuietLine } from './debriefParts';
import { canRemoveEntry, pickedFirst, picksFor, type DebriefAbilities, type DebriefChip, type PickCategory } from './debriefModel';
import { announceDetailChanged, refusalWords } from './debriefClient';
import { withViewTransition } from '../../../../lib/motion';
import CouldntLoad from '../CouldntLoad';

const QUESTION: Record<PickCategory, { title: string; icon: string; empty: string; own: string; hint: boolean }> = {
    // Pass 1k says "Tap a chip or write your own" once, on the first question.
    sustain: { title: 'What to keep doing', icon: 'fa-thumbs-up', empty: 'Nothing in the log to suggest.', own: 'Something to keep doing', hint: true },
    improve: { title: 'What to fix', icon: 'fa-arrow-up-right-dots', empty: 'Nothing in the log to suggest.', own: 'Something to fix', hint: false },
};

/**
 * A pick on its way: the chip shows the state it is about to have (and moves there at once) until the
 * detail read lands. `entryId` is the entry the write made (so a second tap can take it back before the
 * read arrives); `saved` once the server took it, after which the next read is the truth.
 */
interface PendingPick { picked: boolean; entryId: number | null; saved: boolean }

/**
 * Two of the debrief's three questions: what to keep doing and what to fix. The op offers what it
 * noticed as chips (debriefModel `suggestionsFor`); the staff tap the ones that mattered — a pick is
 * a contribution of that category — or write their own words. The picked chips lead, as drawn: a
 * tapped chip moves to its place at once, inside a view transition (folded under reduced motion), and
 * goes back if the server refuses. A member reads what was picked; a question nobody answered draws
 * nothing for them (the entries' read cannot tell "none" from "not read", so no "none" is claimed).
 */
export default function DebriefPicks({ operation, category, abilities, readOnly }: {
    operation: HydratedOperation;
    category: PickCategory;
    abilities: DebriefAbilities;
    readOnly: boolean;
}) {
    const { addContribution, deleteContribution } = useOperations();
    const { currentUser } = useAuth();
    const { addToast } = useNotification();
    const [busy, setBusy] = useState<string | null>(null);
    const [writing, setWriting] = useState(false);
    const [own, setOwn] = useState('');
    const [ownError, setOwnError] = useState<string | null>(null);
    const [pending, setPending] = useState<ReadonlyMap<string, PendingPick>>(() => new Map());

    const q = QUESTION[category];
    const { chips, ownWords } = picksFor(category, operation);

    // A new read of the chips settles the picks on their way: one the read agrees with, or one the
    // server already took (the read after a write is the truth), stops being pending.
    const readSig = chips.map((c) => `${c.text}\u0000${c.entryId ?? ''}`).join('\u0001');
    const [seenSig, setSeenSig] = useState(readSig);
    if (seenSig !== readSig) {
        setSeenSig(readSig);
        if (pending.size > 0) {
            const next = new Map(pending);
            for (const [text, p] of pending) {
                const chip = chips.find((c) => c.text === text);
                if (!chip || p.saved || (chip.entryId !== null) === p.picked) next.delete(text);
            }
            if (next.size !== pending.size) setPending(next);
        }
    }
    const stateOf = (c: DebriefChip): { picked: boolean; entryId: number | null } => {
        const p = pending.get(c.text);
        return p ? { picked: p.picked, entryId: p.entryId } : { picked: c.entryId !== null, entryId: c.entryId };
    };

    // The entries could not be read, so which chips were picked (and the own words) is not known. Said, for everyone
    // — never chips drawn unpicked (a tap would pick one twice), never a question missing as if unanswered.
    if (operation.aarEntriesUnavailable) {
        return (
            <DebriefPanel icon={q.icon} title={q.title} data-testid={`debrief-picks-${category}`}>
                <CouldntLoad what="the answers" operationId={operation.id} />
            </DebriefPanel>
        );
    }

    const canEdit = abilities.editDebrief;
    // Each chip keeps the name of its place in the suggestions, so a view transition moves it.
    const indexed = chips.map((chip, i) => ({ chip, vt: `debrief-${category}-${i}` }));
    const shown = pickedFirst(canEdit ? indexed : indexed.filter((c) => c.chip.entryId !== null), (c) => stateOf(c.chip).picked);
    if (!canEdit && shown.length === 0 && ownWords.length === 0) return null;

    const fail = (e: unknown) => addToast('Not saved', null, '', { variant: 'error', description: refusalWords(e) });

    const toggle = async (chip: DebriefChip) => {
        if (busy) return;
        const now = stateOf(chip);
        setBusy(chip.text);
        withViewTransition(() => setPending((m) => new Map(m).set(chip.text, { picked: !now.picked, entryId: now.picked ? null : now.entryId, saved: false })));
        try {
            let made: number | null = null;
            if (now.picked && now.entryId !== null) {
                await deleteContribution(operation.id, now.entryId);
            } else {
                const res = await addContribution(operation.id, { category, content: chip.text }) as { id?: unknown } | undefined;
                made = typeof res?.id === 'number' ? res.id : null;
            }
            setPending((m) => {
                const p = m.get(chip.text);
                return p ? new Map(m).set(chip.text, { ...p, entryId: p.picked ? made : null, saved: true }) : m;
            });
            announceDetailChanged(operation.id);
        } catch (e) {
            withViewTransition(() => setPending((m) => {
                const next = new Map(m);
                next.delete(chip.text);
                return next;
            }));
            fail(e);
        } finally {
            setBusy(null);
        }
    };

    const remove = async (entryId: number) => {
        if (busy) return;
        setBusy(`own-${entryId}`);
        try {
            await deleteContribution(operation.id, entryId);
            announceDetailChanged(operation.id);
        } catch (e) {
            fail(e);
        } finally {
            setBusy(null);
        }
    };

    const addOwn = async (e: React.FormEvent) => {
        e.preventDefault();
        const content = own.trim();
        if (!content || busy) return;
        setBusy('own');
        setOwnError(null);
        try {
            await addContribution(operation.id, { category, content });
            announceDetailChanged(operation.id);
            setOwn('');
            setWriting(false);
        } catch (err) {
            setOwnError(refusalWords(err));
        } finally {
            setBusy(null);
        }
    };

    return (
        <DebriefPanel
            icon={q.icon}
            title={q.title}
            data-testid={`debrief-picks-${category}`}
            aside={canEdit && q.hint && shown.length > 0 ? <MonoLabel size="xs" tone="faint" className="max-sm:hidden">Tap a chip or write your own</MonoLabel> : null}
        >
            {shown.length > 0 ? (
                <ul className="flex flex-wrap gap-2" aria-label={`${q.title}: suggestions from the log`}>
                    {shown.map(({ chip, vt }) => (
                        <li key={chip.text} className="max-w-full" style={{ viewTransitionName: vt }} data-testid="debrief-chip">
                            <PickChip
                                text={chip.text}
                                picked={stateOf(chip).picked}
                                busy={busy === chip.text}
                                onToggle={canEdit ? () => { void toggle(chip); } : undefined}
                            />
                        </li>
                    ))}
                </ul>
            ) : canEdit ? (
                <QuietLine>{q.empty}</QuietLine>
            ) : null}

            {ownWords.length > 0 && (
                <ul className="mt-3 flex flex-col gap-2">
                    {ownWords.map((e) => (
                        <li key={e.id} className="flex items-start gap-3 rounded-[9px] border border-line bg-ground px-[14px] py-[13px] motion-safe:transition-opacity duration-150 starting:opacity-0">
                            <p className="min-w-0 flex-1 text-[13px] leading-[1.5] text-ink whitespace-pre-wrap break-words">{e.content}</p>
                            {canRemoveEntry(e, currentUser?.id ?? null, abilities, readOnly) && (
                                <button
                                    type="button"
                                    onClick={() => { void remove(e.id); }}
                                    aria-label={`Remove: ${e.content}`}
                                    className="flex-none size-7 -my-1 rounded-md text-dim hover:text-ink hover:bg-ghost outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-accent-line"
                                >
                                    <i className="fa-solid fa-xmark text-[11px]" aria-hidden="true" />
                                </button>
                            )}
                        </li>
                    ))}
                </ul>
            )}

            {canEdit && (writing ? (
                <form onSubmit={addOwn} className="mt-3 flex flex-col gap-2 @min-[36rem]:flex-row @min-[36rem]:items-end">
                    <Field label={q.own} className="flex-1 min-w-0" error={ownError ?? undefined}>
                        <TextInput value={own} onChange={(ev) => setOwn(ev.target.value)} maxLength={OPERATION_TEXT_LIMITS.contribution} autoComplete="off" autoFocus />
                    </Field>
                    <div className="flex gap-2">
                        <ActionButton variant="ghost" size="sm" onClick={() => { setWriting(false); setOwn(''); setOwnError(null); }}>Cancel</ActionButton>
                        <ActionButton type="submit" size="sm" loading={busy === 'own'} disabled={own.trim() === ''}>Add</ActionButton>
                    </div>
                </form>
            ) : (
                <ActionButton variant="link" className="mt-3" icon={<i className="fa-solid fa-pen" />} onClick={() => setWriting(true)}>
                    Write your own
                </ActionButton>
            ))}
        </DebriefPanel>
    );
}
