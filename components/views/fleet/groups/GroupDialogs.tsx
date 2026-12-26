import React, { useMemo, useState } from 'react';
import type { FleetGroupView, FleetHull } from '../../../../types';
import { FleetGroupType } from '../../../../types';
import { ActionButton, Field, Modal, Select, TextArea, TextInput } from '../../../shared/ui';
import { useDiscardQuestion } from '../../../shared/useDiscardQuestion';
import { useMembers } from '../../../../contexts/MembersContext';
import { useData } from '../../../../contexts/DataContext';
import { hullTitle } from '../fleetModel';
import { Unavailable } from '../shell/states';
import { modelWords, ownerShort } from '../fleetList/listModel';
import { descendantsOf, toMove } from './groupMoves';

/**
 * The command reading's dialogs (kit Modals, a sheet on a phone); a group's form, the group a group or a hull moves
 * to, and the hulls to place in a group. Each hands its one choice back; the reading makes the writes through
 * groupMoves, the same calls a drag makes, and closes the dialog only when they landed.
 */

const PRESETS = Object.values(FleetGroupType).filter((t) => t !== FleetGroupType.Custom);
const OTHER = '__other__';
const PLACE_CAP = 200;

export interface GroupFormValue { name: string; type: string; parentId: number | null; commanderId: number | null; description: string }

export function GroupFormDialog({ group, parentId, groups, busy, onClose, onSave }: {
    /** Null: a new group. */
    group: FleetGroupView | null;
    /** A new group's parent (Add a group under). */
    parentId: number | null;
    groups: readonly FleetGroupView[];
    busy: boolean;
    onClose: () => void;
    onSave: (v: GroupFormValue) => void;
}) {
    const discardQuestion = useDiscardQuestion();
    const { members, allUsers } = useMembers();
    const { orgMeta } = useData();
    const clientRoleId = typeof orgMeta?.clientRoleId === 'number' ? orgMeta.clientRoleId : null;
    const startType = group?.type ?? FleetGroupType.Squadron;
    const preset = (PRESETS as string[]).includes(startType);
    const startParent = String(group ? group.parentId ?? '' : parentId ?? '');
    const startCommander = group?.commanderId ? String(group.commanderId) : '';
    const [name, setName] = useState(group?.name ?? '');
    const [typeChoice, setTypeChoice] = useState<string>(preset ? startType : OTHER);
    const [customType, setCustomType] = useState(preset ? '' : startType);
    const [parent, setParent] = useState<string>(startParent);
    const [commander, setCommander] = useState<string>(startCommander);
    const [description, setDescription] = useState(group?.description ?? '');

    // A group may sit under any group but itself and the ones beneath it.
    const parents = useMemo(() => {
        if (!group) return groups;
        const below = descendantsOf(groups.map(toMove), group.id);
        return groups.filter((g) => g.id !== group.id && !below.has(g.id));
    }, [group, groups]);
    // A Client never commands a group: without the org's Client role id there is no list to pick from (fail closed).
    const commanders = clientRoleId === null ? [] : (members ?? []).filter((u) => u.roleId !== clientRoleId).sort((a, b) => a.name.localeCompare(b.name));
    // The commander the group has, when the loaded members do not carry them: kept as a choice, so the picker never draws blank.
    const keptCommander = group?.commanderId && !commanders.some((u) => u.id === group.commanderId)
        ? (allUsers ?? []).find((u) => u.id === group.commanderId)?.name ?? 'Current commander'
        : null;
    const type = typeChoice === OTHER ? customType.trim() : typeChoice;
    const dirty = group
        ? name !== group.name || type !== group.type || description !== (group.description ?? '') || parent !== startParent || commander !== startCommander
        : name.trim() !== '' || description.trim() !== '' || commander !== '';

    return (
        <Modal open onClose={onClose} title={group ? `Edit ${group.name}` : 'Create a group'} size="standard" dirty={dirty} confirmDiscard={discardQuestion}
            onSubmit={() => onSave({ name: name.trim(), type: type || 'Custom', parentId: parent ? Number(parent) : null, commanderId: commander ? Number(commander) : null, description: description.trim() })}
            footer={(
                <>
                    <ActionButton type="button" variant="ghost" onClick={onClose}>Cancel</ActionButton>
                    <ActionButton type="submit" variant="primary" loading={busy} disabled={!name.trim()} data-testid="group-save">{group ? 'Save' : 'Create'}</ActionButton>
                </>
            )}>
            <div className="flex flex-col gap-4">
                <Field label="Name" required>
                    <TextInput value={name} maxLength={80} onChange={(e) => setName(e.target.value)} autoFocus />
                </Field>
                <div className="grid gap-4 sm:grid-cols-2">
                    <Field label="Type">
                        <Select value={typeChoice} onChange={(e) => setTypeChoice(e.target.value)}>
                            {PRESETS.map((t) => <option key={t} value={t}>{t}</option>)}
                            <option value={OTHER}>Another word…</option>
                        </Select>
                    </Field>
                    {typeChoice === OTHER && (
                        <Field label="Your word for it">
                            <TextInput value={customType} maxLength={40} onChange={(e) => setCustomType(e.target.value)} placeholder="Flight" />
                        </Field>
                    )}
                </div>
                <Field label="Sits under">
                    <Select value={parent} onChange={(e) => setParent(e.target.value)}>
                        <option value="">The top level</option>
                        {parents.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}
                    </Select>
                </Field>
                <Field label="Commander">
                    <Select value={commander} onChange={(e) => setCommander(e.target.value)}>
                        <option value="">No commander</option>
                        {keptCommander !== null && group?.commanderId && <option value={group.commanderId}>{`${keptCommander} (current)`}</option>}
                        {commanders.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
                    </Select>
                </Field>
                <Field label="Description">
                    <TextArea rows={3} maxLength={500} value={description} onChange={(e) => setDescription(e.target.value)} />
                </Field>
            </div>
        </Modal>
    );
}

/** Pick a group (Move under…, Move to group…, Place in…). `top` adds "The top level". */
export function PickGroupDialog({ title, choices, top = false, busy, submitLabel = 'Move', onClose, onPick }: {
    title: string;
    choices: ReadonlyArray<{ id: number; name: string; depth: number }>;
    top?: boolean;
    busy: boolean;
    submitLabel?: string;
    onClose: () => void;
    onPick: (groupId: number | null) => void;
}) {
    const discardQuestion = useDiscardQuestion();
    const [opened] = useState<string>(top ? 'top' : choices[0] ? String(choices[0].id) : '');
    const [pick, setPick] = useState<string>(opened);
    return (
        <Modal open onClose={onClose} title={title} size="standard" dirty={pick !== opened} confirmDiscard={discardQuestion}
            onSubmit={() => { if (pick) onPick(pick === 'top' ? null : Number(pick)); }}
            footer={(
                <>
                    <ActionButton type="button" variant="ghost" onClick={onClose}>Cancel</ActionButton>
                    <ActionButton type="submit" variant="primary" loading={busy} disabled={!pick} data-testid="pick-group-save">{submitLabel}</ActionButton>
                </>
            )}>
            {choices.length === 0 && !top ? <p className="text-[13.5px] text-mute">There is no other group.</p> : (
                <Field label="Group">
                    <Select value={pick} onChange={(e) => setPick(e.target.value)} data-testid="pick-group">
                        {top && <option value="top">The top level</option>}
                        {choices.map((g) => <option key={g.id} value={g.id}>{`${' '.repeat(g.depth * 2)}${g.name}`}</option>)}
                    </Select>
                </Field>
            )}
        </Modal>
    );
}

/**
 * Place hulls in a group: the listed hulls not in it, by owner (the org's first, then each member's), searchable, each
 * placed with one button. A hull list that could not be read says so, never "every hull is placed"; past 200 the list
 * says it is the first 200.
 */
export function PlaceHullsDialog({ group, hulls, placedIds, busy, onRetry, onClose, onPlace }: {
    group: FleetGroupView;
    /** Null: the register's hulls could not be read. */
    hulls: readonly FleetHull[] | null;
    /** Hulls already in this group. */
    placedIds: ReadonlySet<number>;
    busy: number | null;
    onRetry?: () => void;
    onClose: () => void;
    onPlace: (hullId: number) => void;
}) {
    const [term, setTerm] = useState('');
    const t = term.trim().toLowerCase();
    const open = (hulls ?? []).filter((h) => !placedIds.has(h.id))
        .filter((h) => !t || [h.name, h.ship?.name, h.ship?.manufacturer, h.owner?.name].some((v) => (v ?? '').toLowerCase().includes(t)));
    // By owner: the org's hulls first, then each member's by name; inside, by the hull's own name.
    const ownerOf = (h: FleetHull) => (h.orgOwned ? 'Owned by the org' : h.owner?.name ?? 'A member');
    const sorted = [...open].sort((a, b) => Number(b.orgOwned) - Number(a.orgOwned) || ownerOf(a).localeCompare(ownerOf(b)) || hullTitle(a).localeCompare(hullTitle(b)));
    const shown = sorted.slice(0, PLACE_CAP);
    const buckets: Array<{ owner: string; hulls: FleetHull[] }> = [];
    for (const h of shown) {
        const owner = ownerOf(h);
        const last = buckets[buckets.length - 1];
        if (last && last.owner === owner) last.hulls.push(h); else buckets.push({ owner, hulls: [h] });
    }
    const counts = new Map<string, number>();
    for (const h of open) counts.set(ownerOf(h), (counts.get(ownerOf(h)) ?? 0) + 1);

    return (
        <Modal open onClose={onClose} title={`Place hulls in ${group.name}`} size="wide"
            footer={<ActionButton type="button" variant="ghost" onClick={onClose}>Done</ActionButton>}>
            <div className="flex flex-col gap-3">
                {hulls === null ? <Unavailable what="the hulls" onRetry={onRetry} /> : (
                    <>
                        <div className="relative">
                            <i className="fa-solid fa-magnifying-glass pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[12px] text-faint" aria-hidden="true" />
                            <TextInput type="search" aria-label="Search the hulls" placeholder="Search hulls, owners, makers" value={term} onChange={(e) => setTerm(e.target.value)} className="pl-9" />
                        </div>
                        {open.length === 0 ? <p className="py-3 text-[13.5px] text-mute">{t ? 'No hull matches.' : 'Every hull is in this group.'}</p> : (
                            <ul className="max-h-[50dvh] overflow-y-auto rounded-lg border border-line" aria-label="Hulls to place" data-testid="place-hulls">
                                {buckets.map((b) => (
                                    <li key={b.owner} data-place-owner={b.owner}>
                                        <p className="sticky top-0 z-base border-b border-line-2 bg-panel-2 px-3 py-1.5 font-mono text-[10.5px] uppercase tracking-[0.12em] text-dim tabular-nums">
                                            {b.owner} · {counts.get(b.owner)}
                                        </p>
                                        <ul className="divide-y divide-line-2">
                                            {b.hulls.map((h) => (
                                                <li key={h.id} className="flex items-center gap-3 px-3 py-2 min-h-12">
                                                    <span className="min-w-0 flex-1">
                                                        <span className="block truncate text-[13.5px] font-semibold text-ink">{hullTitle(h)}</span>
                                                        <span className="block truncate text-[12px] text-dim">{[h.name ? modelWords(h) : null, h.orgOwned ? 'org-owned' : ownerShort(h)].filter(Boolean).join(' · ')}</span>
                                                    </span>
                                                    <ActionButton variant="ghost" size="sm" className="max-md:min-h-11" loading={busy === h.id} onClick={() => onPlace(h.id)} aria-label={`Place ${hullTitle(h)}`}>Place</ActionButton>
                                                </li>
                                            ))}
                                        </ul>
                                    </li>
                                ))}
                            </ul>
                        )}
                        {open.length > shown.length && (
                            <p className="text-[12.5px] text-mute" data-testid="place-capped">First {PLACE_CAP} of {open.length.toLocaleString('en-GB')}. Search to narrow.</p>
                        )}
                    </>
                )}
            </div>
        </Modal>
    );
}
