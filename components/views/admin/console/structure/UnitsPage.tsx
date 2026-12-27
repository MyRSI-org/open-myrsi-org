import React, { useEffect, useState } from 'react';
import type { StructureUnitRow } from '../../../../../types';
import { useAuth } from '../../../../../contexts/AuthContext';
import { useData } from '../../../../../contexts/DataContext';
import { useMembers } from '../../../../../contexts/MembersContext';
import { useNotification } from '../../../../../contexts/NotificationContext';
import { canOpenConsolePage } from '../../../../../lib/navManifest';
import { useViewGateContext } from '../../../../../hooks/useJumpTo';
import { blockData, useStructureChart, useStructureReads } from '../../../../../hooks/useStructure';
import { ActionButton } from '../../../../shared/ui';
import ConsolePage, { ConsoleFootnote } from '../shell/ConsolePage';
import ConsoleSkeleton from '../shell/ConsoleSkeleton';
import ConsoleUnavailable from '../shell/ConsoleUnavailable';
import { useConsoleAddress } from '../shell/useConsoleAddress';
import type { ConsolePageRenderProps } from '../registry/types';
import MoveMembersDialog from './MoveMembersDialog';
import UnitForm from './UnitForm';
import UnitPane, { UnassignedPane } from './UnitPane';
import UnitTree, { UnitPicker, type UnitSelection } from './UnitTree';
import { aboutRow, keyOf, realOf, type Refusal, refusedEdits } from './saveQueue';
import { Refusals, SaveStatus, StaleChart } from './SaveReport';
import { useStillHere } from './useStillHere';
import {
    addUnit, deleteUnit, editUnit, nestUnit, orderUnits, postMembers, structureSaves, typedOf, type RefusedForm,
} from './structureSaves';
import { deleteCascadeSentence, moveBy, siblingSet, treeParentOf, unitTreeRows } from './structureModel';
import { unitFormValues, type UnitFormValues } from './unitFormModel';

/**
 * Structure › Units: the tree on the left, one unit on the right — at 390 the tree becomes a unit picker above the pane. The
 * unit open is the page's `item` (`?view=admin&page=structure.units&item=12`, or `item=unassigned`), so Back returns to the
 * last one.
 *
 * Order is ONE path: Move up / Move down / ⌥↑ / ⌥↓ and a drag on a sibling's edge all send the sibling set's new order
 * through `admin:reorder_units`; "Move under…" and a drag onto a unit both re-parent through `admin:update_unit`, landing
 * last among the new siblings. Every act is drawn at once and saves behind the page, in the order it was made
 * (structureSaves.ts): nothing here waits for a save, one that is refused goes back and says so, and a 409 STALE_LIST (the
 * set changed under the screen) reads the tree again and says so.
 *
 * Every figure is the server's (`structure`, `?reads=unit:<id>`): members are live members, Clients aside, never
 * counted from the roster here. The roster only NAMES people (the lead, the member strip).
 */
type FormState = null | { mode: 'create'; parentId: number | null; draft?: UnitFormValues } | { mode: 'edit'; id: number; draft?: Partial<UnitFormValues> };

export default function UnitsPage({ page, item }: ConsolePageRenderProps) {
    const ctx = useViewGateContext();
    const { hasPermission } = useAuth();
    const { open, setItem } = useConsoleAddress();
    const { units: bundleUnits, ranks: bundleRanks, members, sendStructure } = useMembers();
    const { radioChannels } = useData();
    const { addToast, confirm } = useNotification();

    // The bundle slices realtime refreshes re-read the chart: another admin's move shows here (reference_update), and so
    // does a member posted, moved or gone elsewhere (user_update patches the roster) — the counts and the blocked delete
    // are about members.
    const { read, retry, chart, server, stale, saves, readsKey } = useStructureChart();
    const real = realOf(saves);

    const [movedId, setMovedId] = useState<number | null>(null);
    const [form, setForm] = useState<FormState>(null);
    const [movingMembers, setMovingMembers] = useState(false);

    const units = chart ? blockData(chart.units) : null;
    const unassigned = chart ? blockData(chart.unassigned) : null;

    // A unit made or chosen before it has an id of its own is open here until it has one, then in the address, unless
    // another was opened meanwhile.
    const [pick, setPick] = useState<{ id: number; over: string | null } | null>(null);
    const picked = pick !== null && pick.over === item && units?.some((u) => u.id === real(pick.id)) ? real(pick.id) : null;
    if (pick !== null && pick.over !== item) setPick(null);
    useEffect(() => { if (picked !== null && picked > 0) setItem(String(picked)); }, [picked, setItem]);
    const serverUnits = server ? blockData(server.units) : null;
    const selection = ((): UnitSelection | null => {
        if (picked !== null) return picked;
        if (item === 'unassigned') return 'unassigned';
        const first = units ? unitTreeRows(units)[0]?.unit.id ?? null : null;
        if (item === null || !/^[1-9][0-9]{0,9}$/.test(item)) return first;
        const id = Number(item);
        // One being deleted here has left the tree: the unit above it stands in until the server has agreed.
        const gone = units && !units.some((u) => u.id === id) ? serverUnits?.find((u) => u.id === id) : undefined;
        if (!gone) return id;
        const above = serverUnits ? treeParentOf(serverUnits, gone) : null;
        return above !== null && units?.some((u) => u.id === above) ? above : first;
    })();
    const unit = typeof selection === 'number' && units ? units.find((u) => u.id === selection) ?? null : null;
    const missing = typeof selection === 'number' && units !== null && unit === null;
    const stillHere = useStillHere(item);

    const reads = useStructureReads(unit && unit.id > 0 ? 'unit' : null, unit?.id ?? null, readsKey);

    const canRoster = canOpenConsolePage('people.members', ctx);
    const canMoveMembers = hasPermission('admin:user:update');

    const select = (s: UnitSelection) => {
        if (typeof s === 'number' && s < 0) { setPick({ id: s, over: item }); return; }
        setPick(null);
        setItem(String(s));
    };
    const tell = (title: string, description: string) => addToast(title, null, '', { variant: 'error', description });
    const said = (words: string) => addToast(words, null, '', { variant: 'success' });

    const reorder = (parentId: number | null, ids: number[], moved: number) => {
        setMovedId(moved);
        // The first unit is open by default: it stays open when the first changes, so a second press moves the same one.
        if (item === null && typeof selection === 'number' && selection > 0) setItem(String(selection), { replace: true });
        void structureSaves.add({ ...orderUnits(parentId, siblingSet(units ?? [], moved).ids, ids, sendStructure), tell });
    };

    const move = (u: StructureUnitRow, step: -1 | 1) => {
        if (!units) return;
        const { parentId, ids } = siblingSet(units, u.id);
        const next = moveBy(ids, u.id, step);
        if (next) reorder(parentId, next, u.id);
    };

    const moveUnder = (unitId: number, parentId: number | null) => {
        const moving = units?.find((u) => u.id === unitId);
        if (!moving) return;
        setMovedId(unitId);
        void structureSaves.add({ ...nestUnit(moving, parentId, sendStructure), tell });
    };

    const remove = async (u: StructureUnitRow) => {
        const data = reads.read.status === 'ok' ? reads.read.data : null;
        const parent = units ? treeParentOf(units, u) : null;
        const ok = await confirm({
            title: `Delete ${u.name}?`,
            message: `${data ? `${deleteCascadeSentence(data)} ` : ''}Members stay in the org. This can’t be undone.`,
            confirmText: 'Delete',
            variant: 'danger',
        });
        if (!ok) return;
        const out = await structureSaves.add({ ...deleteUnit(u, sendStructure), tell });
        // Refused in words (409 UNIT_IN_USE: the count and the way out), shown where the delete is.
        if (!out.ok) return;
        said(`Deleted ${u.name}`);
        if (stillHere(String(realOf(structureSaves.get())(u.id)))) setItem(parent !== null && parent > 0 ? String(parent) : null);
    };

    const formUnit = form?.mode === 'edit' ? units?.find((u) => u.id === real(form.id)) ?? null : null;
    const editing = form?.mode === 'edit' ? unitFormValues(bundleUnits.find((u) => u.id === real(form.id)) ?? null, formUnit) : unitFormValues(null, null);
    // The server's own row, never one with a save still out drawn over it.
    const savedRow = formUnit ? serverUnits?.find((u) => u.id === formUnit.id) ?? formUnit : null;
    const savedValues = form?.mode === 'edit' && savedRow ? unitFormValues(bundleUnits.find((u) => u.id === savedRow.id) ?? null, savedRow) : editing;
    const opened = form?.mode === 'edit' && formUnit ? { ...editing, ...typedOf(saves, formUnit.id) } : editing;
    const refusedValues = formUnit ? refusedEdits(aboutRow(saves, `unit:${formUnit.id}`))?.edits as Partial<UnitFormValues> | undefined : undefined;
    const bundleFor = (id: number) => bundleUnits.find((u) => u.id === id) ?? null;

    const saveForm = (values: UnitFormValues, parentId: number | null, patch: Record<string, unknown>, another: boolean): boolean => {
        const name = values.name.trim();
        if (form?.mode === 'create') {
            const temp = structureSaves.tempId();
            if (!another) setPick({ id: temp, over: item });
            void structureSaves.add({ ...addUnit(temp, values, parentId, sendStructure), tell })
                .then((out) => { if (out.ok && !another) said(`Created ${name}`); });
            return true;
        }
        if (!formUnit) return false;
        // Only what changed since the form opened: a field another admin changed meanwhile is theirs and stays.
        void structureSaves.add({ ...editUnit(formUnit, patch, values, sendStructure), tell }).then((out) => { if (out.ok) said(`Saved ${name}`); });
        return true;
    };

    // What was refused about the unit that is open is said in its pane; the rest at the head of the page.
    const about = aboutRow(saves, unit ? `unit:${unit.id}` : null);
    const elsewhere = saves.refusals.filter((r) => !about.includes(r));
    const reopen = (r: Refusal) => {
        const draft = r.draft as RefusedForm | undefined;
        const again = (next: FormState) => () => { structureSaves.dismiss(r.id); setForm(next); };
        if (draft?.form === 'unit') return again({ mode: 'create', parentId: draft.parentId, draft: draft.values });
        if (draft?.form === 'unit-edit' && units?.some((u) => u.id === real(draft.id))) {
            // Every refused edit of the unit goes back into the one form.
            const all = aboutRow(saves, `unit:${real(draft.id)}`).filter((x) => x.edits !== undefined);
            return () => { all.forEach((x) => structureSaves.dismiss(x.id)); setForm({ mode: 'edit', id: draft.id, draft: (refusedEdits(all)?.edits ?? {}) as Partial<UnitFormValues> }); };
        }
        return null;
    };

    const body = () => {
        if (read.status === 'loading') return <div className="p-6"><ConsoleSkeleton rows={6} /></div>;
        if (units === null) return <div className="px-4 py-6 md:px-6"><ConsoleUnavailable onRetry={retry} /></div>;
        return (
            <div className="@container flex min-h-0 flex-1 flex-col">
                <div className="flex min-h-0 flex-1 flex-col @[720px]:flex-row">
                    <aside className="hidden w-[260px] flex-none flex-col overflow-y-auto overscroll-contain border-r border-line-2 @[720px]:flex @[1100px]:w-[300px]" aria-label="Units tree">
                        <UnitTree
                            units={units}
                            unassigned={unassigned}
                            selected={selection}
                            onSelect={select}
                            rowKey={(id) => keyOf(saves, id)}
                            realId={real}
                            onReorder={reorder}
                            onNest={moveUnder}
                            movedId={movedId === null ? null : real(movedId)}
                        />
                    </aside>
                    <div className="shrink-0 border-b border-line-2 px-4 py-3 @[720px]:hidden">
                        <UnitPicker units={units} unassigned={unassigned} selected={selection} onSelect={select} />
                    </div>
                    <div className="min-w-0 flex-1 overflow-y-auto overscroll-contain" data-testid="units-main">
                        {selection === 'unassigned' && (
                            <UnassignedPane count={unassigned} members={members} onOpenRoster={canRoster ? () => open('people.members') : null} />
                        )}
                        {unit && (
                            <UnitPane
                                key={keyOf(saves, unit.id)}
                                unit={unit}
                                units={units}
                                logoUrl={bundleFor(unit.id)?.logoUrl || null}
                                members={members}
                                ranks={bundleRanks}
                                reads={reads}
                                onMove={(step) => move(unit, step)}
                                onMoveUnder={(parentId) => moveUnder(unit.id, parentId)}
                                onEdit={() => setForm({ mode: 'edit', id: unit.id })}
                                onDelete={() => { void remove(unit); }}
                                deleteError={about.find((r) => r.act === 'delete')?.words ?? null}
                                refused={<Refusals refusals={about.filter((r) => r.act !== 'delete')} onDismiss={structureSaves.dismiss} reopen={reopen} />}
                                onOpenRoster={canRoster ? () => open('people.members') : null}
                                onMoveMembers={canMoveMembers ? () => setMovingMembers(true) : null}
                            />
                        )}
                        {missing && (
                            <p className="px-4 py-6 text-[13px] text-mute md:px-6" role="status">Unit not found</p>
                        )}
                        {selection === null && (
                            <p className="px-4 py-6 text-[13px] text-mute md:px-6">No units</p>
                        )}
                        <ConsoleFootnote page={page} className="px-4 pb-6 md:px-6" />
                    </div>
                </div>
            </div>
        );
    };

    return (
        <ConsolePage
            page={page}
            chrome="split"
            barActions={(
                <>
                <SaveStatus saves={saves} />
                <ActionButton size="sm" onClick={() => setForm({ mode: 'create', parentId: unit ? treeParentOf(units ?? [], unit) : null })} icon={<i className="fa-solid fa-plus text-[10px]" />} className="max-md:min-h-11">
                    New unit
                </ActionButton>
                </>
            )}
        >
            <Refusals refusals={elsewhere} onDismiss={structureSaves.dismiss} reopen={reopen} className="px-4 pt-4 md:px-6" />
            <StaleChart stale={stale} onRetry={retry} className="px-4 pt-4 md:px-6" />
            {body()}
            {form && units && (
                <UnitForm
                    mode={form.mode}
                    initial={opened}
                    saved={savedValues}
                    refused={refusedValues}
                    draft={form.draft ? { ...opened, ...form.draft } : null}
                    realId={real}
                    report={<><SaveStatus saves={saves} /><Refusals refusals={saves.refusals} onDismiss={structureSaves.dismiss} /></>}
                    units={units}
                    initialParentId={form.mode === 'create' ? form.parentId : null}
                    members={members}
                    radioChannels={radioChannels ?? []}
                    onClose={() => setForm(null)}
                    onSave={saveForm}
                />
            )}
            {movingMembers && unit && (
                <MoveMembersDialog
                    unitId={unit.id}
                    unitName={unit.name}
                    members={members}
                    onClose={() => setMovingMembers(false)}
                    onMove={async (ids, there) => {
                        const out = await structureSaves.add({ ...postMembers(unit, ids, sendStructure), own: there, tell });
                        // The dialog says it, beside the people it was about.
                        if (!out.ok) throw out.error;
                        const res = out.answer as { updated?: unknown; skipped?: unknown } | null;
                        return { updated: Number(res?.updated ?? 0) || 0, skipped: Number(res?.skipped ?? 0) || 0 };
                    }}
                />
            )}
        </ConsolePage>
    );
}
