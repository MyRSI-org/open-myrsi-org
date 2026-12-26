import React, { useRef, useState } from 'react';
import type { HydratedOperation, OperationCommandNode, OperationLogEntry } from '../../../../types';
import { ActionButton, Field, MemberChip, Modal, MonoLabel, Segmented, Select, TextInput } from '../../../shared/ui';
import { cx } from '../../../shared/ui/surface/cx';
import { FieldSaveGroupContext, useDoneOnceSaved } from '../../../shared/ui/surface/fieldSaveGroup';
import { useDiscardQuestion } from '../../../shared/useDiscardQuestion';
import { useAuth } from '../../../../contexts/AuthContext';
import { useData } from '../../../../contexts/DataContext';
import { useConfig } from '../../../../contexts/ConfigContext';
import { useMembers } from '../../../../contexts/MembersContext';
import { STARCOMMS_UI_ENABLED } from '../../../../featureFlags';
import { opRefusalOf } from '../../../../lib/operations/refusal';
import StarCommsNetsPanel from '../../tools/StarCommsNetsPanel';
import { announceDetailChanged } from '../debrief/debriefClient';
import type { OpAbilities } from '../shell/shellModel';
import BoardHost from '../board/BoardHost';
import OpRadioPanel from '../OpRadioPanel';
import { LoggedOrders } from './MissionSituation';
import { CommsPlan } from './CommsPlan';
import CommandTree from './CommandTree';
import { commandRightsOf } from './commandModel';
import { commandGroups, type CommandGroup } from './planModel';
import { FOCUS, PlanSectionCard } from './planParts';
import CouldntLoad from '../CouldntLoad';
import AutoField from '../../../shared/ui/surface/AutoField';
import InlineAsk from '../../../shared/ui/surface/InlineAsk';
import { PickField, RowRefusal } from './inPlace';
import { opFieldWrite, useOpPaint } from './inPlaceWrite';

const NODE_ICON: Readonly<Record<OperationCommandNode['nodeType'], string>> = Object.freeze({
    command: 'fa-star', unit: 'fa-people-group', position: 'fa-user',
});
const NODE_WORDS: Readonly<Record<OperationCommandNode['nodeType'], string>> = Object.freeze({
    command: 'Command', unit: 'Element', position: 'Position',
});

/** The command list's two views (v15's list and node graph); the choice is this browser's. */
type CommandView = 'list' | 'tree';
const VIEW_KEY = 'myrsi.op.commandView';
const readView = (): CommandView => {
    try { return window.localStorage.getItem(VIEW_KEY) === 'tree' ? 'tree' : 'list'; } catch { return 'list'; }
};
const writeView = (v: CommandView) => {
    try { window.localStorage.setItem(VIEW_KEY, v); } catch { /* a per-browser convenience only */ }
};

/**
 * C · Command & Signal: who commands (the commander and the RUN deputies), the command list or its tree, the comms plan,
 * the op net and the Star Comms monitor while live, and under them the tactical board at full width. Command roles are
 * changed while the operation runs (#65 returns); each live change lands in the ops log.
 */
export function CommandSection({ operation, abilities, orders, timeZone, onManageDeputies }: {
    operation: HydratedOperation;
    abilities: OpAbilities;
    orders: readonly OperationLogEntry[];
    timeZone?: string | null;
    /** Opens the gear's deputies (the staff only). */
    onManageDeputies?: () => void;
}) {
    const [view, setView] = useState<CommandView>(readView);
    const pickView = (v: CommandView) => { setView(v); writeView(v); };
    // Before go-live a role opens in place; while it runs a change is a reassignment, still the picker (each a log line).
    const [open, setOpen] = useState<number | 'new' | null>(null);
    const [reassigning, setReassigning] = useState<OperationCommandNode | null>(null);
    const { hasPermission } = useAuth();
    const { orgMeta, rpcAction } = useData();
    const paint = useOpPaint<{ gone: true }>(operation, rpcAction);
    const { starCommsConfig } = useConfig();
    const nodes = (operation.commandNodes ?? []).filter((n) => !paint.pending.has(`node:${n.id}`));
    const groups = commandGroups(nodes);
    const rights = commandRightsOf(abilities);
    const onEdit = rights.reassignLive
        ? (node: OperationCommandNode) => setReassigning(node)
        : rights.build ? (node: OperationCommandNode) => setOpen(node.id) : undefined;
    const removeNode = (node: OperationCommandNode) => {
        setOpen(null);
        void paint.run(`node:${node.id}`, { gone: true }, 'operation:delete_command_node', { nodeId: node.id });
    };
    // A role open in place closes if the operation goes live under it (a change is then a reassignment, each a log line).
    const openNode = typeof open === 'number' && !rights.reassignLive ? nodes.find((n) => n.id === open) ?? null : null;
    const refusalOf = (id: number) => paint.refusals.get(`node:${id}`) ?? null;
    const tree = view === 'tree' && nodes.length > 0;
    // A refusal is said on its row in the list; the tree (a picture) and a role no longer drawn say it under the list.
    const listed = new Set(tree ? [] : nodes.map((n) => `node:${n.id}`));
    const editor = (node: OperationCommandNode) => (
        <NodeFields operation={operation} node={node} host={abilities.host} canRemove={rights.remove} onRemove={() => removeNode(node)} onDone={() => setOpen(null)} />
    );
    // The Star Comms net monitor (read-only), for a comms manager on an org that uses it: the old My Status tab's gate.
    const starComms = orgMeta?.features?.starcomms as { enabled?: boolean; provider?: string } | undefined;
    const showStarComms = abilities.live && STARCOMMS_UI_ENABLED && hasPermission('comms:manage')
        && !!starComms?.enabled && starComms.provider === 'starcomms' && !!starCommsConfig?.configured;

    return (
        <>
            <PlanSectionCard id="s5" home="command" title="Command & signal">
                {/* Who commands beside the signal; under them the command list across the card (a grid of elements, or
                    the tree at the card's full width). */}
                <div className="grid items-start gap-6 @min-[56rem]:grid-cols-[minmax(0,360px)_minmax(0,1fr)]">
                    <OpCommandCard operation={operation} onManageDeputies={abilities.staff && !abilities.concluded ? onManageDeputies : undefined} />
                    <section aria-label="Signal" className="flex min-w-0 flex-col gap-4" data-testid="command-signal">
                        <CommsPlan operation={operation} canEdit={abilities.editOrder} />
                        {abilities.live && <OpRadioPanel operation={operation} />}
                        {/* empty:hidden: the panel renders nothing once the viewer loses comms:manage (a 403). */}
                        {showStarComms && <div className="empty:hidden" data-testid="op-starcomms"><StarCommsNetsPanel /></div>}
                    </section>
                </div>
                <section id="orbat" data-op-home="orbat" aria-labelledby="orbat-heading" className="mt-6 scroll-mt-28 flex min-w-0 flex-col gap-3 border-t border-line-2 pt-5">
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
                        <h3 id="orbat-heading" className="text-[14px] font-semibold text-accent">Command</h3>
                        <span className="flex-1" aria-hidden="true" />
                        {nodes.length > 0 && (
                            <span data-op-home="command-tree">
                                <Segmented size="sm" label="Show the command as" value={view} onChange={(v) => pickView(v as CommandView)}
                                    options={[{ value: 'list', label: 'List' }, { value: 'tree', label: 'Tree' }]} />
                            </span>
                        )}
                    </div>
                    <div className={cx('grid min-w-0 items-start gap-3', !tree && '@min-[48rem]:grid-cols-2 @min-[80rem]:grid-cols-3')}
                        data-op-home={rights.reassignLive ? 'command-reassign' : undefined} data-testid="command-list">
                        {tree ? (
                            <CommandTree nodes={nodes} onEdit={onEdit} />
                        ) : groups.map((g) => (
                            <CommandGroupCard key={g.node.id} group={g} live={rights.reassignLive} onEdit={onEdit} openId={openNode?.id ?? null} editor={editor} refusalOf={refusalOf} />
                        ))}
                        {/* The tree is drawn as a picture: the role it opens is edited under it. */}
                        {tree && openNode && <div className="rounded-[11px] border border-accent-line bg-ground px-3.5 py-3" data-testid="command-open">{editor(openNode)}</div>}
                        {nodes.length === 0 && !rights.build && <p className="text-[12.5px] text-dim">No command roles yet.</p>}
                        {rights.build && (open === 'new' ? (
                            <NewNodeRow operation={operation} host={abilities.host} onClose={() => setOpen(null)} />
                        ) : (
                            <button type="button" onClick={() => setOpen('new')}
                                className={cx('flex min-h-12 items-center justify-center gap-2 rounded-[11px] border border-dashed border-line-strong px-4 py-3 text-[12.5px] font-semibold text-mute hover:text-ink hover:border-accent-line motion-safe:transition-colors', FOCUS)}>
                                <i className="fa-solid fa-plus text-[11px]" aria-hidden="true" /> Add element or position
                            </button>
                        ))}
                    </div>
                    {[...paint.refusals].filter(([key]) => !listed.has(key)).map(([key, words]) => <RowRefusal key={key} words={words} />)}
                </section>
                <LoggedOrders orders={orders} timeZone={timeZone} />
                {reassigning && (
                    <NodeDialog operation={operation} node={reassigning} parentId={reassigning.parentId ?? null} live={abilities.live} canRemove={rights.remove} host={abilities.host}
                        onClose={() => setReassigning(null)} />
                )}
            </PlanSectionCard>
            <BoardHost operation={operation} abilities={abilities} place="command" />
        </>
    );
}

/** OP COMMAND: the commander and the RUN deputies, as people, never a role name. */
function OpCommandCard({ operation, onManageDeputies }: { operation: HydratedOperation; onManageDeputies?: () => void }) {
    const deputies = operation.runDeputies ?? [];
    return (
        <div className="rounded-[11px] border border-accent-line bg-accent-soft/40 px-4 py-3.5" data-testid="op-command">
            <div className="flex items-center gap-2">
                <MonoLabel as="h4" size="xs" weight="bold" tone="accent" className="tracking-[0.16em]">
                    <i className="fa-solid fa-star mr-1.5" aria-hidden="true" />Op command
                </MonoLabel>
                <span className="flex-1" aria-hidden="true" />
                {onManageDeputies && <ActionButton variant="link" size="sm" onClick={onManageDeputies}>Deputies</ActionButton>}
            </div>
            <ul className="mt-3 flex flex-col gap-2.5">
                {operation.owner && (
                    <li><MemberChip userId={operation.ownerId} person={{ id: operation.ownerId, name: operation.owner.name, avatarUrl: operation.owner.avatarUrl }} density="row" meta="Commander" /></li>
                )}
                {/* Deputies the detail could not read are said, never left off as if there were none. */}
                {operation.runDeputiesUnavailable ? (
                    <li><CouldntLoad what="the deputies" operationId={operation.id} /></li>
                ) : deputies.map((d) => (
                    <li key={d.userId}><MemberChip userId={d.userId} person={{ id: d.userId, name: d.name, avatarUrl: d.avatarUrl }} density="row" meta="Deputy · runs it live" /></li>
                ))}
            </ul>
        </div>
    );
}

function CommandGroupCard({ group, live, onEdit, openId, editor, refusalOf }: {
    group: CommandGroup;
    live: boolean;
    onEdit?: (node: OperationCommandNode) => void;
    /** The role open in place, and its fields. */
    openId: number | null;
    editor: (node: OperationCommandNode) => React.ReactNode;
    /** A refused act on a role (its delete), said on its row. */
    refusalOf: (id: number) => string | null;
}) {
    const { node, rows, filled, positions } = group;
    const verb = live ? 'Reassign' : 'Edit';
    const title = (
        <span className="flex items-center gap-2 min-w-0">
            <i className={cx('fa-solid text-[11px] text-mute', NODE_ICON[node.nodeType])} aria-hidden="true" />
            <span className="min-w-0 truncate text-[13px] font-bold uppercase tracking-[0.02em] text-ink">{node.label}</span>
        </span>
    );
    return (
        <div className="rounded-[11px] border border-line bg-ground px-3.5 py-3" data-testid="command-group">
            <div className="flex items-center gap-2 min-w-0">
                {onEdit
                    ? <button type="button" onClick={() => onEdit(node)} className={cx('min-w-0 text-left rounded-sm hover:text-accent', FOCUS)} aria-label={`${verb} ${node.label}`}>{title}</button>
                    : title}
                <span className="flex-1" aria-hidden="true" />
                {positions > 0 && <span className="font-mono text-[10.5px] tabular-nums text-dim">{filled}/{positions}</span>}
            </div>
            <RowRefusal words={refusalOf(node.id)} className="mt-2" />
            {openId === node.id && <div className="mt-3" data-testid="command-open">{editor(node)}</div>}
            {(node.assignedUser || node.assignedUnit) && (
                <div className="mt-2">
                    {node.assignedUser
                        ? <MemberChip userId={node.assignedUser.id} person={{ id: node.assignedUser.id, name: node.assignedUser.name, avatarUrl: node.assignedUser.avatarUrl }} density="inline" />
                        : <span className="text-[12px] text-ink-2">{node.assignedUnit?.name}</span>}
                </div>
            )}
            {rows.length > 0 && (
                <ul className="mt-2.5 flex flex-col gap-1.5">
                    {rows.map(({ node: n, depth }) => {
                        const open = n.nodeType === 'position' && !n.assignedUser && !n.assignedUnit;
                        if (openId === n.id) {
                            return (
                                <li key={n.id} style={{ marginLeft: `${(depth - 1) * 14}px` }} data-testid="command-open" className="rounded-lg border border-accent-line bg-panel px-2.5 py-2.5 min-w-0">
                                    {editor(n)}
                                </li>
                            );
                        }
                        const refused = refusalOf(n.id);
                        return (
                            <React.Fragment key={n.id}>
                            <li style={{ marginLeft: `${(depth - 1) * 14}px` }} data-testid="command-row"
                                className={cx('flex items-center gap-2.5 rounded-lg px-2.5 py-2 min-w-0', open ? 'border border-dashed border-line-strong' : 'bg-panel')}>
                                {n.nodeType !== 'position' ? (
                                    <span className="flex items-center gap-2 min-w-0 text-[12px] font-semibold text-ink-2">
                                        <i className={cx('fa-solid text-[10px] text-mute', NODE_ICON[n.nodeType])} aria-hidden="true" />
                                        <span className="truncate">{n.label}</span>
                                    </span>
                                ) : <span className="font-mono text-[10px] uppercase tracking-[0.08em] text-dim w-[72px] shrink-0 truncate">{n.label}</span>}
                                <span className="min-w-0 flex-1">
                                    {n.assignedUser
                                        ? <MemberChip userId={n.assignedUser.id} person={{ id: n.assignedUser.id, name: n.assignedUser.name, avatarUrl: n.assignedUser.avatarUrl }} density="inline" />
                                        : n.assignedUnit ? <span className="text-[12px] text-ink-2">{n.assignedUnit.name}</span>
                                            : n.nodeType === 'position' ? <span className="text-[11.5px] italic text-dim">Open</span> : null}
                                </span>
                                {onEdit && (
                                    <button type="button" onClick={() => onEdit(n)} aria-label={`${verb} ${n.label}`} className={cx('shrink-0 size-7 grid place-items-center rounded-md text-dim hover:text-ink hover:bg-ghost', FOCUS)}>
                                        <i className={cx('fa-solid text-[10px]', live ? 'fa-right-left' : 'fa-pen')} aria-hidden="true" />
                                    </button>
                                )}
                            </li>
                            {refused && <li style={{ marginLeft: `${(depth - 1) * 14}px` }} className="px-2.5"><RowRefusal words={refused} /></li>}
                            </React.Fragment>
                        );
                    })}
                </ul>
            )}
        </div>
    );
}

const KIND_OPTIONS = (['command', 'unit', 'position'] as const).map((k) => ({ value: k as string, label: NODE_WORDS[k] }));

/** The roles a node may sit under: never itself, one of its own descendants, or a position. */
function parentsFor(nodes: readonly OperationCommandNode[], node: OperationCommandNode | null): OperationCommandNode[] {
    const below = new Set<number>();
    if (node) {
        const walk = (id: number) => { for (const n of nodes) if (n.parentId === id && !below.has(n.id)) { below.add(n.id); walk(n.id); } };
        walk(node.id);
    }
    return nodes.filter((n) => n.id !== node?.id && !below.has(n.id) && n.nodeType !== 'position');
}

/**
 * A command role open in place before go-live: its name saves on a pause; its kind, where it sits, who holds it and the unit
 * save as picked; Delete (the staff's, before go-live) is asked in the row and paints at once.
 */
function NodeFields({ operation, node, host, canRemove, onRemove, onDone }: {
    operation: HydratedOperation;
    node: OperationCommandNode;
    host: boolean;
    canRemove: boolean;
    onRemove: () => void;
    onDone: () => void;
}) {
    const { rpcAction } = useData();
    const { units } = useMembers();
    const write = opFieldWrite(operation.id, rpcAction);
    const [asking, setAsking] = useState(false);
    const record = `node:${node.id}`;
    const nodes = operation.commandNodes ?? [];
    const roster = (operation.participants ?? []).filter((p) => !p.timeLeft && p.user);
    const update = (data: Record<string, unknown>) => write('operation:update_command_node', { nodeId: node.id, data });
    // Done closes the role once what was typed or picked is saved; a refusal keeps it open with the server's words.
    const row = useDoneOnceSaved(onDone);
    return (
        <FieldSaveGroupContext value={row.report}>
        <div className="flex flex-col gap-3">
            <AutoField label="Name" record={record} value={node.label} maxLength={80} required
                send={(text) => (text.trim() ? update({ label: text.trim() }) : Promise.reject(new Error('Name it.')))} />
            <div className="grid gap-3 sm:grid-cols-2">
                <PickField label="Kind" record={record} value={node.nodeType} options={KIND_OPTIONS} send={(nodeType) => update({ nodeType })} />
                <PickField label="Under" record={record} value={node.parentId ? String(node.parentId) : ''}
                    options={[{ value: '', label: 'Nothing (top of the list)' }, ...parentsFor(nodes, node).map((n) => ({ value: String(n.id), label: n.label }))]}
                    send={(v) => update({ parentId: v ? Number(v) : null })} />
                <PickField label="Held by" record={record} value={node.assignedUserId ? String(node.assignedUserId) : ''}
                    options={[{ value: '', label: 'Nobody' }, ...roster.map((p) => ({ value: String(p.userId), label: p.user.name }))]}
                    send={(v) => update({ assignedUserId: v ? Number(v) : null })} />
                {host && (
                    <PickField label="Unit" record={record} value={node.assignedUnitId ? String(node.assignedUnitId) : ''}
                        options={[{ value: '', label: 'No unit' }, ...(units ?? []).map((u) => ({ value: String(u.id), label: u.name }))]}
                        send={(v) => update({ assignedUnitId: v ? Number(v) : null })} />
                )}
            </div>
            {asking && <InlineAsk question={`Delete ${node.label}?`} confirmLabel="Delete" onConfirm={() => { setAsking(false); onRemove(); }} onKeep={() => setAsking(false)} />}
            <div className="flex items-center gap-2">
                {canRemove && !asking && <ActionButton variant="danger" size="sm" onClick={() => setAsking(true)}>Delete</ActionButton>}
                <span className="flex-1" aria-hidden="true" />
                <ActionButton variant="ghost" size="sm" onClick={row.done}>Done</ActionButton>
            </div>
        </div>
        </FieldSaveGroupContext>
    );
}

/** Add element or position as a new row in the list, with its create button. The refusal is said in the row. */
function NewNodeRow({ operation, host, onClose }: { operation: HydratedOperation; host: boolean; onClose: () => void }) {
    const { rpcAction } = useData();
    const { units } = useMembers();
    const nodes = operation.commandNodes ?? [];
    const roster = (operation.participants ?? []).filter((p) => !p.timeLeft && p.user);
    const [label, setLabel] = useState('');
    const [kind, setKind] = useState<OperationCommandNode['nodeType']>('unit');
    const [parent, setParent] = useState('');
    const [assignee, setAssignee] = useState('');
    const [unit, setUnit] = useState('');
    const [error, setError] = useState<string | null>(null);
    const [busy, setBusy] = useState(false);
    const labelRef = useRef<HTMLInputElement>(null);
    const submit = async () => {
        if (!label.trim()) { setError('Name it.'); labelRef.current?.focus(); return; }
        setBusy(true);
        setError(null);
        try {
            await rpcAction('operation:add_command_node', {
                operationId: operation.id,
                data: {
                    label: label.trim(), nodeType: kind, parentId: parent ? Number(parent) : null, assignedUserId: assignee ? Number(assignee) : null,
                    ...(host ? { assignedUnitId: unit ? Number(unit) : null } : {}), sortOrder: nodes.length,
                },
            });
            announceDetailChanged(operation.id);
            onClose();
        } catch (e) {
            setError(opRefusalOf(e).message);
        } finally {
            setBusy(false);
        }
    };
    return (
        <form
            aria-label="A new element or position"
            data-testid="new-node"
            className="flex flex-col gap-3 rounded-[11px] border border-dashed border-accent-line bg-ground px-3.5 py-3 @min-[48rem]:col-span-full"
            onSubmit={(e) => { e.preventDefault(); void submit(); }}
            onKeyDown={(e) => { if (e.key === 'Escape' && !busy) { e.preventDefault(); e.stopPropagation(); onClose(); } }}
        >
            <Field label="Name" required error={error}>
                <TextInput ref={labelRef} autoFocus value={label} onChange={(e) => { setLabel(e.target.value); setError(null); }} maxLength={80} autoComplete="off" placeholder="SAR element, Lead, Wing…" />
            </Field>
            <div className="grid gap-3 sm:grid-cols-2">
                <Field label="Kind">
                    <Select value={kind} onChange={(e) => setKind(e.target.value as OperationCommandNode['nodeType'])}>
                        {KIND_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                    </Select>
                </Field>
                <Field label="Under">
                    <Select value={parent} onChange={(e) => setParent(e.target.value)}>
                        <option value="">Nothing (top of the list)</option>
                        {parentsFor(nodes, null).map((n) => <option key={n.id} value={n.id}>{n.label}</option>)}
                    </Select>
                </Field>
                <Field label="Held by">
                    <Select value={assignee} onChange={(e) => setAssignee(e.target.value)}>
                        <option value="">Nobody</option>
                        {roster.map((p) => <option key={p.userId} value={p.userId}>{p.user.name}</option>)}
                    </Select>
                </Field>
                {host && (
                    <Field label="Unit">
                        <Select value={unit} onChange={(e) => setUnit(e.target.value)}>
                            <option value="">No unit</option>
                            {(units ?? []).map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
                        </Select>
                    </Field>
                )}
            </div>
            <div className="flex items-center gap-2">
                <ActionButton type="submit" size="sm" loading={busy}>Add</ActionButton>
                <ActionButton variant="ghost" size="sm" onClick={onClose} disabled={busy}>Cancel</ActionButton>
            </div>
        </form>
    );
}

/**
 * Add or change a command role. Before go-live everything about it; while live it is a reassignment (who holds it,
 * or the unit), each one a log line under "command". Delete is before go-live only, and the staff's.
 */
export function NodeDialog({ operation, node, parentId, live, canRemove, host, onClose }: {
    operation: HydratedOperation;
    node: OperationCommandNode | null;
    parentId: number | null;
    live: boolean;
    canRemove: boolean;
    /** The viewer's org hosts the operation: its units are the ones a role may name. */
    host: boolean;
    onClose: () => void;
}) {
    const { rpcAction } = useData();
    const { units } = useMembers();
    const nodes = operation.commandNodes ?? [];
    const roster = (operation.participants ?? []).filter((p) => !p.timeLeft && p.user);
    const reassign = live && !!node;
    const discardQuestion = useDiscardQuestion();
    const [opened] = useState(() => ({
        label: node?.label ?? '',
        kind: node?.nodeType ?? (parentId ? 'position' : 'unit') as OperationCommandNode['nodeType'],
        parent: node ? (node.parentId ? String(node.parentId) : '') : parentId ? String(parentId) : '',
        assignee: node?.assignedUserId ? String(node.assignedUserId) : '',
        unit: node?.assignedUnitId ? String(node.assignedUnitId) : '',
    }));
    const [label, setLabel] = useState(opened.label);
    const [kind, setKind] = useState<OperationCommandNode['nodeType']>(opened.kind);
    const [parent, setParent] = useState(opened.parent);
    const [assignee, setAssignee] = useState(opened.assignee);
    const [unit, setUnit] = useState(opened.unit);
    const dirty = label !== opened.label || kind !== opened.kind || parent !== opened.parent || assignee !== opened.assignee || unit !== opened.unit;
    const [error, setError] = useState<string | null>(null);
    const [nameError, setNameError] = useState<string | null>(null);
    const [busy, setBusy] = useState(false);
    const labelRef = useRef<HTMLInputElement>(null);
    const assigneeRef = useRef<HTMLSelectElement>(null);
    const send = async (action: string, payload: Record<string, unknown>) => {
        setBusy(true);
        setError(null);
        try {
            await rpcAction(action, { operationId: operation.id, ...payload });
            announceDetailChanged(operation.id);
            onClose();
        } catch (e) {
            setError(opRefusalOf(e).message);
        } finally {
            setBusy(false);
        }
    };
    const held = { assignedUserId: assignee ? Number(assignee) : null, ...(host ? { assignedUnitId: unit ? Number(unit) : null } : {}) };
    const save = () => {
        if (reassign && node) {
            void send('operation:update_command_node', { nodeId: node.id, data: held });
            return;
        }
        if (!label.trim()) { setNameError('Name it.'); labelRef.current?.focus(); return; }
        const data = { label: label.trim(), nodeType: kind, parentId: parent ? Number(parent) : null, ...held };
        void (node ? send('operation:update_command_node', { nodeId: node.id, data }) : send('operation:add_command_node', { data: { ...data, sortOrder: nodes.length } }));
    };
    // A node may not sit under itself or under one of its own descendants.
    const below = new Set<number>();
    if (node) {
        const walk = (id: number) => { for (const n of nodes) if (n.parentId === id && !below.has(n.id)) { below.add(n.id); walk(n.id); } };
        walk(node.id);
    }
    const parents = nodes.filter((n) => n.id !== node?.id && !below.has(n.id) && n.nodeType !== 'position');
    const heldBy = (
        <div className={cx('grid gap-3', host && 'sm:grid-cols-2')}>
            <Field label="Held by" error={reassign ? error : undefined}>
                <Select ref={assigneeRef} value={assignee} onChange={(e) => { setAssignee(e.target.value); setError(null); }}>
                    <option value="">Nobody</option>
                    {roster.map((p) => <option key={p.userId} value={p.userId}>{p.user.name}</option>)}
                </Select>
            </Field>
            {host && (
                <Field label="Unit">
                    <Select value={unit} onChange={(e) => setUnit(e.target.value)}>
                        <option value="">No unit</option>
                        {(units ?? []).map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
                    </Select>
                </Field>
            )}
        </div>
    );
    return (
        <Modal
            open
            onClose={onClose}
            title={reassign && node ? `Reassign ${node.label}` : node ? `Edit ${node.label}` : 'Add element or position'}
            dirty={dirty}
            confirmDiscard={discardQuestion}
            consequence={live ? 'The change goes in the ops log.' : undefined}
            onSubmit={save}
            initialFocusRef={reassign ? assigneeRef : labelRef}
            footer={(
                <>
                    {node && canRemove && <ActionButton variant="danger" className="mr-auto" onClick={() => { void send('operation:delete_command_node', { nodeId: node.id }); }}>Delete</ActionButton>}
                    <ActionButton variant="ghost" onClick={onClose}>Cancel</ActionButton>
                    <ActionButton type="submit" loading={busy}>{reassign ? 'Reassign' : 'Save'}</ActionButton>
                </>
            )}
        >
            {reassign ? heldBy : (
                <div className="flex flex-col gap-4">
                    <Field label="Name" required error={nameError}>
                        <TextInput ref={labelRef} value={label} onChange={(e) => { setLabel(e.target.value); setNameError(null); setError(null); }} maxLength={80} autoComplete="off" placeholder="SAR element, Lead, Wing…" />
                    </Field>
                    <div className="grid gap-3 sm:grid-cols-2">
                        <Field label="Kind">
                            <Select value={kind} onChange={(e) => setKind(e.target.value as OperationCommandNode['nodeType'])}>
                                {(['command', 'unit', 'position'] as const).map((k) => <option key={k} value={k}>{NODE_WORDS[k]}</option>)}
                            </Select>
                        </Field>
                        <Field label="Under">
                            <Select value={parent} onChange={(e) => setParent(e.target.value)}>
                                <option value="">Nothing (top of the list)</option>
                                {parents.map((n) => <option key={n.id} value={n.id}>{n.label}</option>)}
                            </Select>
                        </Field>
                    </div>
                    {heldBy}
                    {error && <p role="alert" className="text-[12.5px] text-risk">{error}</p>}
                </div>
            )}
        </Modal>
    );
}
