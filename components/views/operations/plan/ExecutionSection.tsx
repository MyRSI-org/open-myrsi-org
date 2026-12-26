import React, { useMemo, useRef, useState } from 'react';
import {
    PhaseStatus, TaskPriority, TaskStatus,
    type HydratedOperation, type OperationLogEntry, type OperationPhase, type OperationScheduleEntry, type OperationTask,
} from '../../../../types';
import { ActionButton, Field, MemberChip, MonoLabel, Popover, Select, TextArea, TextInput } from '../../../shared/ui';
import AutoField from '../../../shared/ui/surface/AutoField';
import InlineAsk from '../../../shared/ui/surface/InlineAsk';
import SaveLine from '../../../shared/ui/surface/SaveLine';
import { useFieldSave } from '../../../shared/ui/surface/useFieldSave';
import { FieldSaveGroupContext, useCheckedGroupMember, useDoneOnceSaved } from '../../../shared/ui/surface/fieldSaveGroup';
import { cx } from '../../../shared/ui/surface/cx';
import { useData } from '../../../../contexts/DataContext';
import { opRefusalOf } from '../../../../lib/operations/refusal';
import { clock24, zonedParts } from '../../../../lib/operations/lanes';
import { normalizeClock, wallTimeToIso } from '../create/createModel';
import { announceDetailChanged } from '../debrief/debriefClient';
import type { OpAbilities } from '../shell/shellModel';
import { LoggedOrders } from './MissionSituation';
import { paintExecution, phaseGroupsOf, type ExecPaint } from './planModel';
import { FOCUS, PlanSectionCard } from './planParts';
import { PickField, RowRefusal } from './inPlace';
import { opFieldWrite, useOpPaint } from './inPlaceWrite';

type Rpc = (action: string, payload: Record<string, unknown>) => Promise<unknown>;
type Write = (action: string, payload: Record<string, unknown>) => Promise<unknown>;

const PHASE_STATE_WORDS: Readonly<Record<string, string>> = Object.freeze({
    [PhaseStatus.Active]: 'Running', [PhaseStatus.Completed]: 'Done', [PhaseStatus.Skipped]: 'Skipped',
});

const KIND_OPTIONS = [
    { value: 'sequential', label: 'In order (advanced on the wall)' },
    { value: 'contingency', label: 'If needed (outside the order)' },
] as const;
const PRIORITY_OPTIONS = Object.values(TaskPriority).map((p) => ({ value: p as string, label: p as string }));

/** The row open in place, or a new one being written. */
type Open =
    | { kind: 'phase'; id: number }
    | { kind: 'task'; id: number }
    | { kind: 'milestone'; id: number }
    | { kind: 'new-phase' }
    | { kind: 'new-task'; phaseId: number | null }
    | { kind: 'new-milestone'; phaseId: number | null };

/**
 * E · Execution: the phases that drive Live. Each phase lists its milestones (a time and a label) and its tasks
 * (who has them, how urgent). The staff write them and put them in order (drag a card, or Move earlier / later
 * from its menu) before go-live; after it the order is frozen and a phase moves only by Advance on Live. A phase,
 * a task or a milestone opens in place and saves itself; Add is a new row with its create button; a move or a
 * delete paints at once.
 */
export function ExecutionSection({ operation, abilities, orders, timeZone }: {
    operation: HydratedOperation;
    abilities: OpAbilities;
    orders: readonly OperationLogEntry[];
    timeZone?: string | null;
}) {
    const { rpcAction } = useData();
    const paint = useOpPaint<ExecPaint>(operation, rpcAction);
    const write = opFieldWrite(operation.id, rpcAction);
    const shownOp = useMemo(() => paintExecution(operation, paint.pending), [operation, paint.pending]);
    const groups = useMemo(() => phaseGroupsOf(shownOp), [shownOp]);
    const phases = groups.filter((g) => g.phase).map((g) => g.phase as OperationPhase);
    const [open, setOpen] = useState<Open | null>(null);
    const [asking, setAsking] = useState<string | null>(null);
    const [drag, setDrag] = useState<{ id: number; over: number | null } | null>(null);
    const edit = abilities.editOrder;
    const close = () => setOpen(null);
    // The operation went live under an open row (or an ask): it closes. The order is frozen; a change is then a logged order.
    if (!edit && (open !== null || asking !== null)) {
        setOpen(null);
        setAsking(null);
    }

    // Every phase whose position changed is written once, each a paint of the new order on one key (they queue).
    const reorder = (next: OperationPhase[]) => {
        const ids = next.map((p) => p.id);
        next.forEach((p, i) => {
            if (phases[i]?.id !== p.id) void paint.run('phases', { order: ids }, 'operation:update_phase', { phaseId: p.id, data: { sortOrder: i } });
        });
    };
    const move = (phase: OperationPhase, by: -1 | 1) => {
        const i = phases.indexOf(phase);
        const j = i + by;
        if (j < 0 || j >= phases.length) return;
        const next = [...phases];
        [next[i], next[j]] = [next[j], next[i]];
        reorder(next);
    };
    // A dragged card dropped on another takes its place.
    const dropOn = (targetId: number) => {
        const from = phases.findIndex((p) => p.id === drag?.id);
        const to = phases.findIndex((p) => p.id === targetId);
        setDrag(null);
        if (from < 0 || to < 0 || from === to) return;
        const next = [...phases];
        const [moved] = next.splice(from, 1);
        next.splice(to, 0, moved);
        reorder(next);
    };
    const remove = (key: string, action: string, payload: Record<string, unknown>) => {
        setAsking(null);
        if (open && `${open.kind}:${'id' in open ? open.id : ''}` === key) setOpen(null);
        void paint.run(key, { gone: true }, action, payload);
    };

    const count = phases.length;
    const orderRefusal = paint.refusals.get('phases');
    return (
        <PlanSectionCard
            id="execution-card"
            home="execution-phases"
            title={count > 0 ? `Execution · ${count} phase${count === 1 ? '' : 's'}` : 'Execution'}
            aside={edit && open?.kind !== 'new-phase' ? (
                <ActionButton variant="link" size="sm" icon={<i className="fa-solid fa-plus" />} onClick={() => setOpen({ kind: 'new-phase' })}>
                    Add phase
                </ActionButton>
            ) : undefined}
        >
            <RowRefusal words={orderRefusal} className="mb-3" />
            {groups.length === 0 && open?.kind !== 'new-phase' ? (
                <p className="text-[13px] italic text-dim">{edit ? 'No phases yet.' : 'No phases written.'}</p>
            ) : (
                <ol className="grid gap-2.5 grid-cols-[repeat(auto-fit,minmax(168px,1fr))]" data-testid="plan-phases">
                    {groups.map((g) => {
                        const index = g.phase ? phases.indexOf(g.phase) : -1;
                        const firstTime = g.milestones.map((m) => Date.parse(m.scheduledTime)).filter(Number.isFinite).sort((a, b) => a - b)[0];
                        const state = g.phase ? PHASE_STATE_WORDS[g.phase.status] : undefined;
                        const running = g.phase?.status === PhaseStatus.Active;
                        const phaseId = g.phase?.id ?? null;
                        const draggable = edit && phaseId !== null && phases.length > 1 && !open;
                        const phaseOpen = !!g.phase && open?.kind === 'phase' && open.id === g.phase.id;
                        // A card holding an open row takes the whole row of the grid: the fields need the width.
                        const holdsOpen = phaseOpen
                            || (open?.kind === 'task' && g.tasks.some((t) => t.id === open.id))
                            || (open?.kind === 'milestone' && g.milestones.some((m) => m.id === open.id))
                            || ((open?.kind === 'new-task' || open?.kind === 'new-milestone') && open.phaseId === phaseId && !!g.phase);
                        const phaseKey = g.phase ? `phase:${g.phase.id}` : null;
                        return (
                            <li
                                key={g.phase ? `p${g.phase.id}` : 'loose'}
                                data-testid="exec-phase"
                                draggable={draggable || undefined}
                                onDragStart={draggable ? (ev) => { ev.dataTransfer.effectAllowed = 'move'; ev.dataTransfer.setData('text/plain', String(phaseId)); setDrag({ id: phaseId as number, over: null }); } : undefined}
                                onDragOver={draggable && drag ? (ev) => { ev.preventDefault(); if (drag.over !== phaseId) setDrag({ ...drag, over: phaseId as number }); } : undefined}
                                onDrop={draggable && drag ? (ev) => { ev.preventDefault(); dropOn(phaseId as number); } : undefined}
                                onDragEnd={draggable ? () => setDrag(null) : undefined}
                                className={cx('flex flex-col min-w-0 rounded-[11px] border bg-ground px-4 py-[15px] motion-safe:transition-[opacity,border-color,box-shadow] duration-150',
                                    running ? 'border-accent-line' : 'border-line',
                                    holdsOpen && 'col-span-full',
                                    draggable && 'cursor-grab active:cursor-grabbing',
                                    drag?.id === phaseId && 'opacity-50',
                                    drag && drag.over === phaseId && drag.id !== phaseId && 'border-accent shadow-[0_0_0_3px_var(--color-accent-soft)]')}
                            >
                                <div className="flex items-center gap-2 min-w-0">
                                    <MonoLabel size="xs" weight="bold" tone={running ? 'accent' : 'faint'} className="tracking-[0.14em] shrink-0">
                                        {g.phase ? `Phase ${index + 1}` : 'General'}
                                    </MonoLabel>
                                    {g.phase?.phaseType === 'contingency' && <MonoLabel size="xs" tone="warn">If needed</MonoLabel>}
                                    <span className="flex-1" aria-hidden="true" />
                                    {firstTime !== undefined && <span className="font-mono text-[10px] tabular-nums text-dim">{clock24(firstTime, timeZone)}</span>}
                                    {edit && g.phase && (
                                        <PhaseMenu
                                            phase={g.phase}
                                            first={index === 0}
                                            last={index === phases.length - 1}
                                            onEdit={() => setOpen({ kind: 'phase', id: (g.phase as OperationPhase).id })}
                                            onMove={(by) => move(g.phase as OperationPhase, by)}
                                            onAddTask={() => setOpen({ kind: 'new-task', phaseId: (g.phase as OperationPhase).id })}
                                            onAddMilestone={() => setOpen({ kind: 'new-milestone', phaseId: (g.phase as OperationPhase).id })}
                                            onDelete={() => setAsking(phaseKey)}
                                        />
                                    )}
                                </div>
                                {phaseOpen && g.phase ? (
                                    <PhaseFields phase={g.phase} write={write} onDone={close} />
                                ) : (
                                    <>
                                        <h3 className="mt-2.5 text-[14px] font-bold leading-snug text-ink break-words">{g.phase ? g.phase.name : 'Not in a phase'}</h3>
                                        {g.phase?.description && <p className="mt-1.5 text-[12px] leading-relaxed text-mute break-words">{g.phase.description}</p>}
                                    </>
                                )}
                                {phaseKey && asking === phaseKey && g.phase && (
                                    <InlineAsk className="mt-3" question={`Delete ${g.phase.name}?`} consequence="Its tasks and milestones stay, without a phase." confirmLabel="Delete"
                                        onConfirm={() => remove(phaseKey, 'operation:delete_phase', { phaseId: (g.phase as OperationPhase).id })} onKeep={() => setAsking(null)} />
                                )}
                                {phaseKey && <RowRefusal words={paint.refusals.get(phaseKey)} className="mt-2" />}
                                {(g.milestones.length > 0 || g.tasks.length > 0) && (
                                    <ul className="mt-3 flex flex-col gap-1.5 border-t border-line-2 pt-2.5">
                                        {g.milestones.map((m) => {
                                            const at = Date.parse(m.scheduledTime);
                                            const key = `milestone:${m.id}`;
                                            if (open?.kind === 'milestone' && open.id === m.id) {
                                                return (
                                                    <li key={`m${m.id}`} className="rounded-lg border border-line bg-panel px-3 py-3" data-testid="milestone-open">
                                                        <MilestoneFields entry={m} phases={phases} timeZone={timeZone} write={write} onDone={close} onDelete={() => setAsking(key)} />
                                                        {asking === key && <InlineAsk className="mt-3" question={`Delete ${m.label}?`} confirmLabel="Delete" onConfirm={() => remove(key, 'operation:delete_schedule_entry', { entryId: m.id })} onKeep={() => setAsking(null)} />}
                                                    </li>
                                                );
                                            }
                                            return (
                                                <li key={`m${m.id}`} className="flex flex-col gap-1 min-w-0 text-[12px]">
                                                    <span className="flex items-baseline gap-2 min-w-0">
                                                        <span className="font-mono text-[10px] tabular-nums text-dim w-9 shrink-0">{Number.isFinite(at) ? clock24(at, timeZone) : '--:--'}</span>
                                                        {edit ? (
                                                            <button type="button" onClick={() => setOpen({ kind: 'milestone', id: m.id })} className={cx('min-w-0 text-left text-ink-2 hover:text-ink break-words rounded-sm', FOCUS)}>
                                                                {m.label}
                                                            </button>
                                                        ) : <span className="min-w-0 text-ink-2 break-words">{m.label}</span>}
                                                    </span>
                                                    <RowRefusal words={paint.refusals.get(key)} />
                                                </li>
                                            );
                                        })}
                                        {g.tasks.map((t) => {
                                            const key = `task:${t.id}`;
                                            if (open?.kind === 'task' && open.id === t.id) {
                                                return (
                                                    <li key={`t${t.id}`} className="rounded-lg border border-line bg-panel px-3 py-3" data-testid="task-open">
                                                        <TaskFields task={t} phases={phases} operation={operation} write={write} onDone={close} onDelete={() => setAsking(key)} />
                                                        {asking === key && <InlineAsk className="mt-3" question={`Delete ${t.title}?`} confirmLabel="Delete" onConfirm={() => remove(key, 'operation:delete_task', { taskId: t.id })} onKeep={() => setAsking(null)} />}
                                                    </li>
                                                );
                                            }
                                            return (
                                                <li key={`t${t.id}`} className="flex items-start gap-2 min-w-0 text-[12px]" data-testid="plan-task">
                                                    <i className={cx('fa-solid mt-[3px] w-3 text-center text-[9px]', t.status === TaskStatus.Completed ? 'fa-check text-ok' : 'fa-square text-faint')} aria-hidden="true" />
                                                    <span className="min-w-0 flex-1">
                                                        {edit ? (
                                                            <button type="button" onClick={() => setOpen({ kind: 'task', id: t.id })} className={cx('text-left text-ink hover:text-accent break-words rounded-sm', FOCUS)}>
                                                                {t.title}
                                                            </button>
                                                        ) : <span className="text-ink break-words">{t.title}</span>}
                                                        {t.assignedUser && (
                                                            <span className="mt-1 flex">
                                                                <MemberChip userId={t.assignedUser.id} person={{ id: t.assignedUser.id, name: t.assignedUser.name, avatarUrl: t.assignedUser.avatarUrl }} density="inline" />
                                                            </span>
                                                        )}
                                                        {!t.assignedUser && t.assignedUnit && <span className="mt-1 block font-mono text-[10px] uppercase text-dim">{t.assignedUnit.name}</span>}
                                                        <RowRefusal words={paint.refusals.get(key)} className="mt-1" />
                                                    </span>
                                                </li>
                                            );
                                        })}
                                    </ul>
                                )}
                                {g.phase && open?.kind === 'new-task' && open.phaseId === g.phase.id && (
                                    <NewTaskRow phaseId={g.phase.id} operation={operation} rpc={rpcAction} onClose={close} />
                                )}
                                {g.phase && open?.kind === 'new-milestone' && open.phaseId === g.phase.id && (
                                    <NewMilestoneRow phaseId={g.phase.id} operation={operation} timeZone={timeZone} rpc={rpcAction} onClose={close} />
                                )}
                                <span className="flex-1" aria-hidden="true" />
                                {state && <MonoLabel as="p" size="xs" tone={running ? 'accent' : 'faint'} className="mt-3 tracking-[0.12em]">{state}</MonoLabel>}
                            </li>
                        );
                    })}
                    {open?.kind === 'new-phase' && (
                        <li className="col-span-full rounded-[11px] border border-dashed border-accent-line bg-ground px-4 py-[15px]" data-testid="new-phase">
                            <NewPhaseRow sortOrder={(operation.phases ?? []).length} operationId={operation.id} rpc={rpcAction} onClose={close} />
                        </li>
                    )}
                </ol>
            )}
            <LoggedOrders orders={orders} timeZone={timeZone} />
        </PlanSectionCard>
    );
}

function PhaseMenu({ phase, first, last, onEdit, onMove, onAddTask, onAddMilestone, onDelete }: {
    phase: OperationPhase; first: boolean; last: boolean;
    onEdit: () => void; onMove: (by: -1 | 1) => void; onAddTask: () => void; onAddMilestone: () => void; onDelete: () => void;
}) {
    const [open, setOpen] = useState(false);
    const item = cx('w-full rounded-md px-2.5 py-2 text-left text-[12.5px] text-ink-2 hover:bg-panel-2 hover:text-ink', FOCUS);
    const pick = (fn: () => void) => () => { setOpen(false); fn(); };
    return (
        <Popover
            open={open}
            onOpenChange={setOpen}
            label={`${phase.name}: phase actions`}
            role="menu"
            placement="bottom-end"
            className="w-52"
            trigger={(t) => (
                <button {...t} type="button" aria-label={`${phase.name}: phase actions`} className={cx('size-7 -my-1 grid place-items-center rounded-md text-dim hover:text-ink hover:bg-ghost', FOCUS)}>
                    <i className="fa-solid fa-ellipsis text-[12px]" aria-hidden="true" />
                </button>
            )}
        >
            <ul className="flex flex-col">
                <li><button type="button" role="menuitem" className={item} onClick={pick(onEdit)}>Edit the phase</button></li>
                <li><button type="button" role="menuitem" className={item} onClick={pick(onAddTask)}>Add a task</button></li>
                <li><button type="button" role="menuitem" className={item} onClick={pick(onAddMilestone)}>Add a milestone</button></li>
                {!first && <li><button type="button" role="menuitem" className={item} onClick={pick(() => onMove(-1))}>Move earlier</button></li>}
                {!last && <li><button type="button" role="menuitem" className={item} onClick={pick(() => onMove(1))}>Move later</button></li>}
                <li><button type="button" role="menuitem" className={cx(item, 'text-risk hover:text-risk')} onClick={pick(onDelete)}>Delete the phase</button></li>
            </ul>
        </Popover>
    );
}

/** A required name saves only once it says something; empty, the line says so in place. */
const named = (words: string, send: (text: string) => Promise<unknown>) => (text: string) => (text.trim() ? send(text.trim()) : Promise.reject(new Error(words)));

/** The open row's foot: Delete (asked in the row) on the left, Done on the right (it closes the row once its fields are saved). */
function RowFoot({ onDone, onDelete, deleteLabel }: { onDone: () => void; onDelete?: () => void; deleteLabel?: string }) {
    return (
        <div className="mt-3 flex items-center gap-2">
            {onDelete && <ActionButton variant="danger" size="sm" onClick={onDelete}>{deleteLabel ?? 'Delete'}</ActionButton>}
            <span className="flex-1" aria-hidden="true" />
            <ActionButton variant="ghost" size="sm" onClick={onDone}>Done</ActionButton>
        </div>
    );
}

/** A phase open in place: its name and what happens save on a pause, its kind as picked. */
function PhaseFields({ phase, write, onDone }: { phase: OperationPhase; write: Write; onDone: () => void }) {
    const record = `phase:${phase.id}`;
    const update = (data: Record<string, unknown>) => write('operation:update_phase', { phaseId: phase.id, data });
    const row = useDoneOnceSaved(onDone);
    return (
        <FieldSaveGroupContext value={row.report}>
        <div className="mt-3 flex flex-col gap-3" data-testid="phase-open">
            <AutoField label="Name" record={record} value={phase.name} maxLength={120} required send={named('Name the phase.', (name) => update({ name }))} />
            <AutoField kind="area" label="What happens" record={record} value={phase.description ?? ''} maxLength={1000} rows={3}
                hint="A member whose phase this is reads it as their job when nobody wrote them a task."
                send={(text) => update({ description: text.trim() || null })} />
            <PickField label="Kind" record={record} value={phase.phaseType ?? 'sequential'} options={KIND_OPTIONS} send={(phaseType) => update({ phaseType })} />
            <RowFoot onDone={row.done} />
        </div>
        </FieldSaveGroupContext>
    );
}

function phaseOptions(phases: readonly OperationPhase[]) {
    return [{ value: '', label: 'Not in a phase' }, ...phases.map((p) => ({ value: String(p.id), label: p.name }))];
}

/** A task open in place: the words on a pause, who has it, its phase and its priority as picked. */
function TaskFields({ task, phases, operation, write, onDone, onDelete }: {
    task: OperationTask; phases: OperationPhase[]; operation: HydratedOperation; write: Write; onDone: () => void; onDelete: () => void;
}) {
    const record = `task:${task.id}`;
    const roster = (operation.participants ?? []).filter((p) => !p.timeLeft && p.user);
    const update = (data: Record<string, unknown>) => write('operation:update_task', { taskId: task.id, data });
    const row = useDoneOnceSaved(onDone);
    return (
        <FieldSaveGroupContext value={row.report}>
        <div className="flex flex-col gap-3">
            <AutoField label="Task" record={record} value={task.title} maxLength={200} required
                hint="The member it is given to reads it as their job while its phase runs."
                send={named('Write the task.', (title) => update({ title }))} />
            <AutoField kind="area" label="Details" record={record} value={task.description ?? ''} maxLength={1000} rows={2} send={(text) => update({ description: text.trim() || null })} />
            <div className="grid gap-3 sm:grid-cols-3">
                <PickField label="Given to" record={record} value={task.assignedUserId ? String(task.assignedUserId) : ''}
                    options={[{ value: '', label: 'Nobody yet' }, ...roster.map((p) => ({ value: String(p.userId), label: p.user.name }))]}
                    send={(v) => update({ assignedUserId: v ? Number(v) : null })} />
                <PickField label="Phase" record={record} value={task.phaseId ? String(task.phaseId) : ''} options={phaseOptions(phases)} send={(v) => update({ phaseId: v ? Number(v) : null })} />
                <PickField label="Priority" record={record} value={task.priority ?? TaskPriority.Normal} options={PRIORITY_OPTIONS} send={(priority) => update({ priority })} />
            </div>
            <RowFoot onDone={row.done} onDelete={onDelete} />
        </div>
        </FieldSaveGroupContext>
    );
}

const pad2 = (n: number) => String(n).padStart(2, '0');
function wallOf(ms: number, timeZone?: string | null): { date: string; time: string } {
    if (!Number.isFinite(ms)) return { date: '', time: '' };
    const p = zonedParts(ms, timeZone);
    return { date: `${p.year}-${pad2(p.month)}-${pad2(p.day)}`, time: `${pad2(p.hour)}:${pad2(p.minute)}` };
}
const WHEN_WORDS = 'Give the milestone a date and a 24-hour time, like 20:15.';

/**
 * A milestone's time, saved as one value on Enter or leaving either box once both parse (never on a pause). A time that does
 * not parse is said under the field and holds the row's Done open until it parses or is put back.
 */
function WhenField({ record, iso, timeZone, send }: { record: string; iso: string; timeZone?: string | null; send: (at: string) => Promise<unknown> }) {
    const read = wallOf(Date.parse(iso), timeZone);
    const [date, setDate] = useState(read.date);
    const [time, setTime] = useState(read.time);
    const [bad, setBad] = useState(false);
    // Typed into a box and not yet checked: Done checks it as leaving the box would.
    const typedRef = useRef(false);
    const save = useFieldSave<string>((at) => send(at), { record });
    const commit = (d = date, t = time) => {
        typedRef.current = false;
        const at = wallTimeToIso(d, normalizeClock(t), timeZone);
        if (!at) { setBad(true); return; }
        setBad(false);
        setTime(normalizeClock(t));
        if (Date.parse(at) !== Date.parse(iso) || save.held) save.commit(at);
    };
    useCheckedGroupMember(bad, () => { if (typedRef.current) commit(); });
    const enter = (e: React.KeyboardEvent) => { if (e.key === 'Enter') { e.preventDefault(); commit(); } };
    return (
        <div className="flex flex-col gap-1">
            <div className="grid gap-3 grid-cols-[minmax(0,1fr)_110px]">
                <Field label="Date" error={bad ? WHEN_WORDS : undefined}>
                    <TextInput type="date" value={date} onChange={(e) => { setDate(e.target.value); setBad(false); typedRef.current = true; }} onBlur={(e) => commit(e.target.value, time)} onKeyDown={enter} />
                </Field>
                <Field label="At">
                    <TextInput value={time} onChange={(e) => { setTime(e.target.value); setBad(false); typedRef.current = true; }} onBlur={(e) => commit(date, e.target.value)} onKeyDown={enter}
                        inputMode="numeric" placeholder="20:15" maxLength={5} autoComplete="off" className="font-mono" />
                </Field>
            </div>
            <SaveLine state={save.state} onRetry={save.retry} />
        </div>
    );
}

/** A milestone open in place: its label and notes on a pause, its time on Enter or leaving, its phase as picked. */
function MilestoneFields({ entry, phases, timeZone, write, onDone, onDelete }: {
    entry: OperationScheduleEntry; phases: OperationPhase[]; timeZone?: string | null; write: Write; onDone: () => void; onDelete: () => void;
}) {
    const record = `milestone:${entry.id}`;
    const update = (data: Record<string, unknown>) => write('operation:update_schedule_entry', { entryId: entry.id, data });
    const row = useDoneOnceSaved(onDone);
    return (
        <FieldSaveGroupContext value={row.report}>
        <div className="flex flex-col gap-3">
            <AutoField label="Milestone" record={record} value={entry.label} maxLength={200} required send={named('Name the milestone.', (label) => update({ label }))} />
            <WhenField record={record} iso={entry.scheduledTime} timeZone={timeZone} send={(scheduledTime) => update({ scheduledTime })} />
            <PickField label="Phase" record={record} value={entry.phaseId ? String(entry.phaseId) : ''} options={phaseOptions(phases)} send={(v) => update({ phaseId: v ? Number(v) : null })} />
            <AutoField label="Notes" record={record} value={entry.notes ?? ''} maxLength={300} send={(text) => update({ notes: text.trim() || null })} />
            <RowFoot onDone={row.done} onDelete={onDelete} />
        </div>
        </FieldSaveGroupContext>
    );
}

/** A new row's create (a create keeps its create button): the refusal said in the row, the detail read again after. */
function useCreate(operationId: string, rpc: Rpc, onClose: () => void) {
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const create = async (action: string, data: Record<string, unknown>) => {
        setBusy(true);
        setError(null);
        try {
            await rpc(action, { operationId, data });
            announceDetailChanged(operationId);
            onClose();
        } catch (e) {
            setError(opRefusalOf(e).message);
        } finally {
            setBusy(false);
        }
    };
    return { busy, error, setError, create };
}

function NewRowFoot({ busy, addLabel, onCancel }: { busy: boolean; addLabel: string; onCancel: () => void }) {
    return (
        <div className="flex items-center gap-2">
            <ActionButton type="submit" size="sm" loading={busy}>{addLabel}</ActionButton>
            <ActionButton variant="ghost" size="sm" onClick={onCancel} disabled={busy}>Cancel</ActionButton>
        </div>
    );
}

/** Esc leaves a new row unwritten. */
const escapes = (onCancel: () => void, busy: boolean) => (e: React.KeyboardEvent) => {
    if (e.key === 'Escape' && !busy) { e.preventDefault(); e.stopPropagation(); onCancel(); }
};

function NewPhaseRow({ sortOrder, operationId, rpc, onClose }: { sortOrder: number; operationId: string; rpc: Rpc; onClose: () => void }) {
    const [name, setName] = useState('');
    const [description, setDescription] = useState('');
    const [kind, setKind] = useState<string>('sequential');
    const { busy, error, setError, create } = useCreate(operationId, rpc, onClose);
    const nameRef = useRef<HTMLInputElement>(null);
    const submit = (e: React.FormEvent) => {
        e.preventDefault();
        if (!name.trim()) { setError('Name the phase.'); nameRef.current?.focus(); return; }
        void create('operation:add_phase', { name: name.trim(), description: description.trim() || null, phaseType: kind, sortOrder });
    };
    return (
        <form className="flex flex-col gap-3" onSubmit={submit} onKeyDown={escapes(onClose, busy)} aria-label="A new phase">
            <MonoLabel size="xs" weight="bold" tone="accent" className="tracking-[0.14em]">New phase</MonoLabel>
            <Field label="Name" required error={error}>
                <TextInput ref={nameRef} autoFocus value={name} onChange={(e) => { setName(e.target.value); setError(null); }} maxLength={120} autoComplete="off" placeholder="Form up at Grim HEX" />
            </Field>
            <Field label="What happens" hint="A member whose phase this is reads it as their job when nobody wrote them a task.">
                <TextArea value={description} onChange={(e) => setDescription(e.target.value)} maxLength={1000} rows={2} />
            </Field>
            <Field label="Kind">
                <Select value={kind} onChange={(e) => setKind(e.target.value)}>
                    {KIND_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                </Select>
            </Field>
            <NewRowFoot busy={busy} addLabel="Add the phase" onCancel={onClose} />
        </form>
    );
}

function NewTaskRow({ phaseId, operation, rpc, onClose }: { phaseId: number; operation: HydratedOperation; rpc: Rpc; onClose: () => void }) {
    const [title, setTitle] = useState('');
    const [assignee, setAssignee] = useState('');
    const [priority, setPriority] = useState<string>(TaskPriority.Normal);
    const { busy, error, setError, create } = useCreate(operation.id, rpc, onClose);
    const titleRef = useRef<HTMLInputElement>(null);
    const roster = (operation.participants ?? []).filter((p) => !p.timeLeft && p.user);
    const submit = (e: React.FormEvent) => {
        e.preventDefault();
        if (!title.trim()) { setError('Write the task.'); titleRef.current?.focus(); return; }
        void create('operation:add_task', {
            title: title.trim(), description: null, priority, assignedUserId: assignee ? Number(assignee) : null, phaseId,
            taskType: 'primary', sortOrder: (operation.tasks ?? []).length,
        });
    };
    return (
        <form className="mt-3 flex flex-col gap-3 rounded-lg border border-dashed border-accent-line bg-panel px-3 py-3" onSubmit={submit} onKeyDown={escapes(onClose, busy)} aria-label="A new task" data-testid="new-task">
            <Field label="Task" required error={error}>
                <TextInput ref={titleRef} autoFocus value={title} onChange={(e) => { setTitle(e.target.value); setError(null); }} maxLength={200} autoComplete="off" />
            </Field>
            <div className="grid gap-3 sm:grid-cols-2">
                <Field label="Given to">
                    <Select value={assignee} onChange={(e) => setAssignee(e.target.value)}>
                        <option value="">Nobody yet</option>
                        {roster.map((p) => <option key={p.userId} value={p.userId}>{p.user.name}</option>)}
                    </Select>
                </Field>
                <Field label="Priority">
                    <Select value={priority} onChange={(e) => setPriority(e.target.value)}>
                        {PRIORITY_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                    </Select>
                </Field>
            </div>
            <NewRowFoot busy={busy} addLabel="Add the task" onCancel={onClose} />
        </form>
    );
}

function NewMilestoneRow({ phaseId, operation, timeZone, rpc, onClose }: { phaseId: number; operation: HydratedOperation; timeZone?: string | null; rpc: Rpc; onClose: () => void }) {
    const seed = wallOf(operation.scheduledStart ? Date.parse(operation.scheduledStart) : NaN, timeZone);
    const [label, setLabel] = useState('');
    const [date, setDate] = useState(seed.date);
    const [time, setTime] = useState('');
    const { busy, error, setError, create } = useCreate(operation.id, rpc, onClose);
    const labelRef = useRef<HTMLInputElement>(null);
    const submit = (e: React.FormEvent) => {
        e.preventDefault();
        if (!label.trim()) { setError('Name the milestone.'); labelRef.current?.focus(); return; }
        const at = wallTimeToIso(date, normalizeClock(time), timeZone);
        if (!at) { setError(WHEN_WORDS); return; }
        void create('operation:add_schedule_entry', { label: label.trim(), scheduledTime: at, notes: null, phaseId, sortOrder: (operation.scheduleEntries ?? []).length });
    };
    return (
        <form className="mt-3 flex flex-col gap-3 rounded-lg border border-dashed border-accent-line bg-panel px-3 py-3" onSubmit={submit} onKeyDown={escapes(onClose, busy)} aria-label="A new milestone" data-testid="new-milestone">
            <Field label="Milestone" required error={error}>
                <TextInput ref={labelRef} autoFocus value={label} onChange={(e) => { setLabel(e.target.value); setError(null); }} maxLength={200} autoComplete="off" placeholder="Waypoint 3 reached" />
            </Field>
            <div className="grid gap-3 grid-cols-[minmax(0,1fr)_110px]">
                <Field label="Date"><TextInput type="date" value={date} onChange={(e) => setDate(e.target.value)} /></Field>
                <Field label="At">
                    <TextInput value={time} onChange={(e) => setTime(e.target.value)} onBlur={(e) => setTime(normalizeClock(e.target.value))} inputMode="numeric" placeholder="20:15" maxLength={5} autoComplete="off" className="font-mono" />
                </Field>
            </div>
            <NewRowFoot busy={busy} addLabel="Add the milestone" onCancel={onClose} />
        </form>
    );
}
