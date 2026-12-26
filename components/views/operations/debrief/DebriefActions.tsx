import React, { useId, useMemo, useState } from 'react';
import type { AAREntry, HydratedOperation, User } from '../../../../types';
import { useOperations } from '../../../../contexts/OperationsContext';
import { useMembers } from '../../../../contexts/MembersContext';
import { useAuth, useFormatDate } from '../../../../contexts/AuthContext';
import { useNotification } from '../../../../contexts/NotificationContext';
import { useData } from '../../../../contexts/DataContext';
import ActionButton from '../../../shared/ui/surface/ActionButton';
import Field, { INPUT_CLASS, TextInput, useFieldControl } from '../../../shared/ui/surface/Field';
import MemberChip from '../../../shared/ui/surface/MemberChip';
import Popover from '../../../shared/ui/surface/Popover';
import { cx } from '../../../shared/ui/surface/cx';
import { toChipData } from '../../../../lib/memberChip';
import { OPERATION_TEXT_LIMITS } from '../../../../lib/operations/phase';
import { DebriefPanel } from './debriefParts';
import { actionsOf, canCompleteAction, canRemoveEntry, type DebriefAbilities } from './debriefModel';
import { announceDetailChanged, refusalWords } from './debriefClient';
import CouldntLoad from '../CouldntLoad';
import EligibleStatus, { MemberPickEmpty } from '../EligibleStatus';
import { useEligiblePicks } from '../useEligiblePicks';

const FOCUS = 'outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-line';
/** The most people the assignee picker lists at once (the rest are found by name). */
export const ASSIGNEE_PICKS = 12;

/**
 * "Who it lands on": a search picker (the deputies' picker in Administer). Who is offered is the SERVER's answer, asked as it
 * opens (operation:get_eligible_members' `seat`: who would see this operation once on it), named from the host org's
 * directory, the people on the operation first; at most twelve, the rest found by name. On a PIN operation someone off the
 * roster can still be refused at Assign: said under the field in the server's words, nothing written.
 */
function AssigneePicker({ operation, value, onPick }: { operation: HydratedOperation; value: number | null; onPick: (id: number) => void }) {
    const { rpcAction } = useData();
    const { members, rosterState } = useMembers();
    const field = useFieldControl();
    const [open, setOpen] = useState(false);
    const [q, setQ] = useState('');
    const searchId = useId();
    const eligible = useEligiblePicks(rpcAction, 'operation:get_eligible_members', operation.id, 'seat');
    const allowed = eligible.view.state === 'ready' ? eligible.view.ids : null;
    const term = q.trim().toLowerCase();
    const choices = useMemo(() => {
        if (allowed === null) return [];
        const onOp = new Set(operation.participants.map((p) => p.userId));
        return members
            .filter((m) => allowed.has(m.id) && (!term || m.name.toLowerCase().includes(term) || (m.rsiHandle ?? '').toLowerCase().includes(term)))
            .map((m) => ({ m, onOp: onOp.has(m.id) }))
            .sort((a, b) => Number(b.onOp) - Number(a.onOp) || a.m.name.localeCompare(b.m.name) || a.m.id - b.m.id)
            .slice(0, ASSIGNEE_PICKS);
    }, [allowed, members, operation.participants, term]);
    const picked = value === null ? null : (members.find((m) => m.id === value) ?? null);
    const close = () => { setOpen(false); setQ(''); };
    return (
        <Popover
            open={open}
            onOpenChange={(next) => { if (next) { setOpen(true); eligible.ask(); } else close(); }}
            label="Who it lands on"
            role="dialog"
            placement="bottom-start"
            className="w-72"
            trigger={(t) => (
                <button
                    {...t}
                    type="button"
                    id={field.id ?? t.id}
                    aria-label={picked ? `Who it lands on: ${picked.name}` : 'Who it lands on'}
                    aria-describedby={field.describedBy}
                    aria-invalid={field.invalid || undefined}
                    data-testid="debrief-assignee"
                    className={cx(INPUT_CLASS, 'flex min-h-11 items-center gap-2 py-2 text-left')}
                >
                    {picked
                        ? <MemberChip userId={picked.id} person={toChipData(picked)} density="inline" link="none" className="min-w-0 flex-1" />
                        : <span className="flex-1 text-faint">Pick someone</span>}
                    <i className="fa-solid fa-chevron-down text-[9px] text-dim" aria-hidden="true" />
                </button>
            )}
        >
            <div className="flex flex-col gap-2 p-1">
                {/* Its own id and never invalid: inside the Field it would otherwise take the trigger's. Enter never sends the form. */}
                <TextInput id={searchId} aria-invalid={false} type="search" value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') e.preventDefault(); }}
                    placeholder="Find a member" aria-label="Find a member" autoComplete="off" className="py-2" />
                <ul className="flex max-h-64 flex-col overflow-y-auto" aria-label="Members">
                    <EligibleStatus view={eligible.view} onRetry={eligible.ask} checking="Checking who can take it" failed="Couldn't check who can take it." />
                    {allowed !== null && choices.length === 0 && <MemberPickEmpty rosterState={rosterState} members={members.length} none={term ? 'Nobody matches.' : 'Nobody can take it.'} />}
                    {choices.map(({ m, onOp }) => (
                        <li key={m.id}>
                            <button type="button" onClick={() => { onPick(m.id); close(); }} aria-pressed={m.id === value}
                                className={cx('w-full rounded-md px-2 py-1.5 text-left hover:bg-panel-2', m.id === value && 'bg-accent-soft', FOCUS)}>
                                <MemberChip userId={m.id} person={toChipData(m)} density="row" link="none" meta={onOp ? 'On this operation' : undefined} />
                            </button>
                        </li>
                    ))}
                </ul>
            </div>
        </Popover>
    );
}

/**
 * The debrief's actions: the only part of a debrief that outlives it. Each lands on a named person as
 * OWED work (the server's notice, resolved by marking it done, by a withdrawal or a reassignment). The
 * staff add one — text and who — before the lock; its assignee or the staff mark it done at any time
 * (an owed action outlives the lock); the staff withdraw an open one. The server refuses an assignee
 * who could not open this operation, in words shown under the picker.
 */
export default function DebriefActions({ operation, abilities, readOnly }: { operation: HydratedOperation; abilities: DebriefAbilities; readOnly: boolean }) {
    const { addAction, completeAction, deleteContribution } = useOperations();
    const { memberById } = useMembers();
    const { currentUser } = useAuth();
    const fmt = useFormatDate();
    const { addToast, confirm } = useNotification();
    const [adding, setAdding] = useState(false);
    const [text, setText] = useState('');
    const [assigneeId, setAssigneeId] = useState<number | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [saving, setSaving] = useState(false);
    const [busyId, setBusyId] = useState<number | null>(null);

    const viewerId = currentUser?.id ?? null;
    const actions = actionsOf(operation);
    const canAdd = abilities.editDebrief;

    // The entries could not be read — the actions are not known, so none is listed, counted or added over
    // them; said to everyone (owed actions outlive the report, so "there are none" would be a claim).
    if (operation.aarEntriesUnavailable) {
        return (
            <DebriefPanel icon="fa-clipboard-check" title="Actions" data-testid="debrief-actions">
                <CouldntLoad what="the actions" operationId={operation.id} />
            </DebriefPanel>
        );
    }

    if (!canAdd && actions.length === 0) return null;

    const personFor = (id: number | undefined, embed: User | undefined) => {
        if (typeof id !== 'number') return null;
        const known = memberById.get(id);
        if (known) return toChipData(known);
        return embed ? toChipData(embed) : null;
    };
    const nameOf = (id: number | undefined): string | null => {
        if (typeof id !== 'number') return null;
        return memberById.get(id)?.name ?? operation.participants.find((p) => p.userId === id)?.user?.name ?? null;
    };

    const submit = async (e: React.FormEvent) => {
        e.preventDefault();
        const words = text.trim();
        const id = assigneeId;
        if (!words || id === null || saving) return;
        setSaving(true);
        setError(null);
        try {
            await addAction(operation.id, { text: words, assigneeId: id });
            announceDetailChanged(operation.id);
            setText('');
            setAssigneeId(null);
            setAdding(false);
        } catch (err) {
            setError(refusalWords(err));
        } finally {
            setSaving(false);
        }
    };

    const markDone = async (entry: AAREntry) => {
        if (busyId !== null) return;
        setBusyId(entry.id);
        try {
            await completeAction(operation.id, entry.id);
            announceDetailChanged(operation.id);
        } catch (err) {
            addToast('Not marked done', null, '', { variant: 'error', description: refusalWords(err) });
        } finally {
            setBusyId(null);
        }
    };

    const withdraw = async (entry: AAREntry) => {
        if (busyId !== null) return;
        const who = nameOf(entry.assigneeId);
        const ok = await confirm({
            title: 'Withdraw this action?',
            message: who ? `It comes off the debrief and off ${who}'s list.` : 'It comes off the debrief.',
            confirmText: 'Withdraw',
            variant: 'danger',
        });
        if (!ok) return;
        setBusyId(entry.id);
        try {
            await deleteContribution(operation.id, entry.id);
            announceDetailChanged(operation.id);
        } catch (err) {
            addToast('Not withdrawn', null, '', { variant: 'error', description: refusalWords(err) });
        } finally {
            setBusyId(null);
        }
    };

    return (
        <DebriefPanel
            icon="fa-clipboard-check"
            title={actions.length > 0 ? `Actions · ${actions.length} assigned` : 'Actions'}
            data-testid="debrief-actions"
        >
            <ul className="flex flex-col gap-[9px]">
                {actions.map((a) => {
                    const done = !!a.doneAt;
                    const completable = canCompleteAction(a, viewerId, abilities, readOnly);
                    const removable = !done && canRemoveEntry(a, viewerId, abilities, readOnly);
                    const person = personFor(a.assigneeId, a.assignee);
                    const doneBy = nameOf(a.doneBy);
                    return (
                        <li
                            key={a.id}
                            data-testid={`debrief-action-${a.id}`}
                            className="flex items-center gap-[11px] rounded-[9px] border border-line bg-ground px-[13px] py-3 motion-safe:transition-[opacity,transform] duration-200 starting:opacity-0 starting:-translate-y-1"
                        >
                            {completable ? (
                                <button
                                    type="button"
                                    onClick={() => { void markDone(a); }}
                                    disabled={busyId === a.id}
                                    aria-label={`Mark done: ${a.content}`}
                                    className={cx('flex-none -m-2 size-9 grid place-items-center rounded-lg text-dim hover:text-accent hover:bg-ghost', FOCUS, busyId === a.id && 'opacity-60')}
                                >
                                    <i className="fa-regular fa-square text-[13px]" aria-hidden="true" />
                                </button>
                            ) : (
                                <i
                                    className={cx('flex-none text-[13px]', done ? 'fa-solid fa-square-check text-ok motion-safe:transition-transform duration-150 starting:scale-50' : 'fa-regular fa-square text-faint')}
                                    aria-hidden="true"
                                />
                            )}
                            {/* Wide: text, then who it lands on at the row's end (as drawn). Narrow: who goes under the text. */}
                            <div className="flex min-w-0 flex-1 flex-col gap-1.5 @min-[36rem]:flex-row @min-[36rem]:items-center @min-[36rem]:gap-[11px]">
                                <div className="min-w-0 flex-1">
                                    <p className={cx('text-[13px] font-medium leading-[1.4] text-pretty break-words', done ? 'text-mute line-through decoration-line-strong' : 'text-ink')}>{a.content}</p>
                                    {done && (
                                        <p className="mt-1 font-mono text-[10.5px] leading-tight text-mute">
                                            {doneBy ? `Done by ${doneBy}` : 'Done'}{a.doneAt ? ` · ${fmt.date(a.doneAt)}` : ''}
                                        </p>
                                    )}
                                </div>
                                {person ? (
                                    <MemberChip userId={a.assigneeId} person={person} density="inline" className="min-w-0 @min-[36rem]:max-w-[40%] @min-[36rem]:flex-none" />
                                ) : (
                                    <span className="text-faint">·</span>
                                )}
                            </div>
                            {removable && (
                                <button
                                    type="button"
                                    onClick={() => { void withdraw(a); }}
                                    aria-label={`Withdraw: ${a.content}`}
                                    title="Withdraw"
                                    className={cx('flex-none -my-1 size-7 grid place-items-center rounded-md text-faint hover:bg-ghost hover:text-ink', FOCUS)}
                                >
                                    <i className="fa-solid fa-xmark text-[11px]" aria-hidden="true" />
                                </button>
                            )}
                        </li>
                    );
                })}
                {canAdd && !adding && (
                    <li>
                        <button
                            type="button"
                            onClick={() => { setAdding(true); setError(null); }}
                            className={cx('flex w-full items-center gap-[10px] rounded-[9px] border border-dashed border-line-strong px-[13px] py-3 text-left text-[12.5px] font-medium text-mute hover:border-accent-line hover:text-ink motion-safe:transition-colors duration-150', FOCUS)}
                        >
                            <i className="fa-solid fa-plus text-[11px] text-dim" aria-hidden="true" />
                            Add an action and assign it
                        </button>
                    </li>
                )}
            </ul>
            {canAdd && adding && (
                <form onSubmit={submit} className="mt-3 flex flex-col gap-3 rounded-[9px] border border-dashed border-accent-line p-[13px] motion-safe:transition-opacity duration-150 starting:opacity-0" data-testid="debrief-action-form">
                    <Field label="Action" hint={`${text.length} / ${OPERATION_TEXT_LIMITS.action}`}>
                        <TextInput value={text} onChange={(e) => setText(e.target.value)} maxLength={OPERATION_TEXT_LIMITS.action} autoComplete="off" autoFocus />
                    </Field>
                    <Field label="Who it lands on" error={error ?? undefined}>
                        <AssigneePicker operation={operation} value={assigneeId} onPick={(id) => { setAssigneeId(id); setError(null); }} />
                    </Field>
                    <div className="flex justify-end gap-2">
                        <ActionButton variant="ghost" size="sm" onClick={() => { setAdding(false); setError(null); }} disabled={saving}>Cancel</ActionButton>
                        <ActionButton type="submit" size="sm" loading={saving} disabled={text.trim() === '' || assigneeId === null}>Assign</ActionButton>
                    </div>
                </form>
            )}
        </DebriefPanel>
    );
}
