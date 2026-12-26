import React, { useMemo, useState } from 'react';
import type { StructureUnitRow } from '../../../../../types';
import { useAuth } from '../../../../../contexts/AuthContext';
import { useData } from '../../../../../contexts/DataContext';
import { useMembers } from '../../../../../contexts/MembersContext';
import { useNotification } from '../../../../../contexts/NotificationContext';
import { canOpenConsolePage } from '../../../../../lib/navManifest';
import { useViewGateContext } from '../../../../../hooks/useJumpTo';
import { blockData, useStructure, useStructureReads, useStructureRefreshKey } from '../../../../../hooks/useStructure';
import { ActionButton, Banner } from '../../../../shared/ui';
import ConsolePage, { ConsoleFootnote } from '../shell/ConsolePage';
import ConsoleSkeleton from '../shell/ConsoleSkeleton';
import ConsoleUnavailable from '../shell/ConsoleUnavailable';
import { useConsoleAddress } from '../shell/useConsoleAddress';
import type { ConsolePageRenderProps } from '../registry/types';
import MoveMembersDialog from './MoveMembersDialog';
import UnitForm from './UnitForm';
import UnitPane, { UnassignedPane } from './UnitPane';
import UnitTree, { UnitPicker, type UnitSelection } from './UnitTree';
import { codeOf, deleteCascadeSentence, moveBy, nextSortOrder, refusalWords, siblingSet, treeParentOf, unitTreeRows } from './structureModel';
import { unitCreatePayload, unitFormValues } from './unitFormModel';

/**
 * Structure › Units: the tree on the left, one unit on the right — at 390 the tree becomes a unit picker above the pane. The
 * unit open is the page's `item` (`?view=admin&page=structure.units&item=12`, or `item=unassigned`), so Back returns to the
 * last one.
 *
 * Order is ONE path: Move up / Move down / ⌥↑ / ⌥↓ and a drag on a sibling's edge all send the sibling set's new order
 * through `admin:reorder_units`; "Move under…" and a drag onto a unit both re-parent through `admin:update_unit`,
 * landing last among the new siblings. While a reorder is out the tree shows it; a 409 STALE_LIST (the set changed under
 * the screen) reads the tree again and says so.
 *
 * Every figure is the server's (`structure`, `?reads=unit:<id>`): members are live members, Clients aside, never
 * counted from the roster here. The roster only NAMES people (the lead, the member strip).
 */
const STALE_WORDS = 'The order changed while you were moving it, so the tree was read again. Try the move again.';
const isId = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v > 0;

type FormState = null | { mode: 'create'; parentId: number | null } | { mode: 'edit'; id: number };

export default function UnitsPage({ page, item }: ConsolePageRenderProps) {
    const ctx = useViewGateContext();
    const { hasPermission } = useAuth();
    const { open, setItem } = useConsoleAddress();
    const { units: bundleUnits, ranks: bundleRanks, members } = useMembers();
    const { rpcAction, refreshMainState, radioChannels } = useData();
    const { addToast, confirm } = useNotification();

    // The bundle slices realtime refreshes re-read the chart: another admin's move shows here (reference_update), and so
    // does a member posted, moved or gone elsewhere (user_update patches the roster) — the counts and the blocked delete
    // are about members.
    const refreshKey = useStructureRefreshKey();
    const { read, retry } = useStructure(refreshKey);

    const [pending, setPending] = useState<StructureUnitRow[] | null>(null);
    const [busy, setBusy] = useState(false);
    const [notice, setNotice] = useState<string | null>(null);
    const [movedId, setMovedId] = useState<number | null>(null);
    const [form, setForm] = useState<FormState>(null);
    const [movingMembers, setMovingMembers] = useState(false);
    const [deleteError, setDeleteError] = useState<{ id: number; words: string } | null>(null);
    const [writes, setWrites] = useState(0);

    const serverUnits = read.status === 'ok' ? blockData(read.data.units) : null;
    const units = pending ?? serverUnits;
    const unassigned = read.status === 'ok' ? blockData(read.data.unassigned) : null;

    const selection: UnitSelection | null = useMemo(() => {
        if (item === 'unassigned') return 'unassigned';
        if (item !== null && /^[1-9][0-9]{0,9}$/.test(item)) return Number(item);
        return units ? unitTreeRows(units)[0]?.unit.id ?? null : null;
    }, [item, units]);
    const unit = typeof selection === 'number' && units ? units.find((u) => u.id === selection) ?? null : null;
    const missing = typeof selection === 'number' && units !== null && unit === null;

    const readsKey = useMemo(() => [writes, refreshKey], [writes, refreshKey]);
    const reads = useStructureReads(unit ? 'unit' : null, unit?.id ?? null, readsKey);

    const canRoster = canOpenConsolePage('people.members', ctx);
    const canMoveMembers = hasPermission('admin:user:update');

    const select = (s: UnitSelection) => { setNotice(null); setItem(String(s)); };
    const settle = async () => {
        setWrites((n) => n + 1);
        await retry();
        void refreshMainState();
    };

    const reorder = async (parentId: number | null, ids: number[], moved: number) => {
        if (!units || busy) return;
        // The tree shows the new order while the write is out (steps of ten, as the server writes them).
        setPending(units.map((u) => {
            const i = ids.indexOf(u.id);
            return i >= 0 ? { ...u, sortOrder: (i + 1) * 10 } : u;
        }));
        setBusy(true);
        setNotice(null);
        setMovedId(moved);
        try {
            await rpcAction('admin:reorder_units', { ids, parentId });
            await settle();
        } catch (err) {
            if (codeOf(err) === 'STALE_LIST') {
                setNotice(STALE_WORDS);
                await retry();
            } else {
                addToast('The new order was not saved', null, '', { variant: 'error', description: refusalWords(err, 'Try again.') });
            }
        } finally {
            setPending(null);
            setBusy(false);
        }
    };

    const move = (u: StructureUnitRow, step: -1 | 1) => {
        if (!units) return;
        const { parentId, ids } = siblingSet(units, u.id);
        const next = moveBy(ids, u.id, step);
        if (next) void reorder(parentId, next, u.id);
    };

    const moveUnder = async (unitId: number, parentId: number | null) => {
        if (!units || busy) return;
        setBusy(true);
        setNotice(null);
        try {
            await rpcAction('admin:update_unit', { id: unitId, parentUnitId: parentId, sortOrder: nextSortOrder(units, parentId, unitId) });
            setMovedId(unitId);
            await settle();
        } catch (err) {
            addToast('The unit was not moved', null, '', { variant: 'error', description: refusalWords(err, 'Try again.') });
        } finally {
            setBusy(false);
        }
    };

    const remove = async (u: StructureUnitRow) => {
        if (!units || busy) return;
        const data = reads.read.status === 'ok' ? reads.read.data : null;
        const ok = await confirm({
            title: `Delete ${u.name}?`,
            message: `${data ? `${deleteCascadeSentence(data)} ` : ''}Nobody leaves the org. This cannot be undone.`,
            confirmText: 'Delete',
            variant: 'danger',
        });
        if (!ok) return;
        setBusy(true);
        setDeleteError(null);
        try {
            await rpcAction('admin:delete_unit', { unitId: u.id });
            const parent = treeParentOf(units, u);
            addToast(`Deleted ${u.name}`, null, '', { variant: 'success' });
            setItem(parent !== null ? String(parent) : null);
            await settle();
        } catch (err) {
            // Refused in words (409 UNIT_IN_USE: the count and the way out), shown where the delete is.
            setDeleteError({ id: u.id, words: refusalWords(err, 'The unit was not deleted. Try again.') });
            setWrites((n) => n + 1);
        } finally {
            setBusy(false);
        }
    };

    const formUnit = form?.mode === 'edit' ? units?.find((u) => u.id === form.id) ?? null : null;
    const bundleFor = (id: number) => bundleUnits.find((u) => u.id === id) ?? null;

    const saveForm = async (values: ReturnType<typeof unitFormValues>, parentId: number | null, patch: Record<string, unknown>) => {
        if (!units || !form) return;
        if (form.mode === 'create') {
            const created = await rpcAction('admin:add_unit', unitCreatePayload(values, parentId, nextSortOrder(units, parentId)));
            const id = (created as { id?: unknown } | null)?.id;
            addToast(`Created ${values.name.trim()}`, null, '', { variant: 'success' });
            await settle();
            if (isId(id)) setItem(String(id));
            return;
        }
        // Only what changed since the form opened: a field another admin changed meanwhile is theirs and stays.
        await rpcAction('admin:update_unit', { id: form.id, ...patch });
        addToast(`Saved ${values.name.trim()}`, null, '', { variant: 'success' });
        await settle();
    };

    const body = () => {
        if (read.status === 'loading') return <div className="p-6"><ConsoleSkeleton rows={6} /></div>;
        if (read.status === 'error' || units === null) return <div className="px-4 py-6 md:px-6"><ConsoleUnavailable onRetry={retry} /></div>;
        return (
            <div className="@container flex min-h-0 flex-1 flex-col">
                <div className="flex min-h-0 flex-1 flex-col @[720px]:flex-row">
                    <aside className="hidden w-[260px] flex-none flex-col overflow-y-auto overscroll-contain border-r border-line-2 @[720px]:flex @[1100px]:w-[300px]" aria-label="Units tree">
                        <UnitTree
                            units={units}
                            unassigned={unassigned}
                            selected={selection}
                            onSelect={select}
                            canMove={!busy}
                            onReorder={(parentId, ids, moved) => { void reorder(parentId, ids, moved); }}
                            onNest={(unitId, parentId) => { void moveUnder(unitId, parentId); }}
                            movedId={movedId}
                        />
                    </aside>
                    <div className="shrink-0 border-b border-line-2 px-4 py-3 @[720px]:hidden">
                        <UnitPicker units={units} unassigned={unassigned} selected={selection} onSelect={select} />
                    </div>
                    <div className="min-w-0 flex-1 overflow-y-auto overscroll-contain" data-testid="units-main">
                        {notice && (
                            <div className="px-4 pt-4 md:px-6">
                                <Banner tone="warn" variant="boxed" title={notice} />
                            </div>
                        )}
                        {selection === 'unassigned' && (
                            <UnassignedPane count={unassigned} members={members} onOpenRoster={canRoster ? () => open('people.members') : null} />
                        )}
                        {unit && (
                            <UnitPane
                                key={unit.id}
                                unit={unit}
                                units={units}
                                logoUrl={bundleFor(unit.id)?.logoUrl || null}
                                members={members}
                                ranks={bundleRanks}
                                reads={reads}
                                busy={busy}
                                onMove={(step) => move(unit, step)}
                                onMoveUnder={(parentId) => { void moveUnder(unit.id, parentId); }}
                                onEdit={() => setForm({ mode: 'edit', id: unit.id })}
                                onDelete={() => { void remove(unit); }}
                                deleteError={deleteError?.id === unit.id ? deleteError.words : null}
                                onOpenRoster={canRoster ? () => open('people.members') : null}
                                onMoveMembers={canMoveMembers ? () => setMovingMembers(true) : null}
                            />
                        )}
                        {missing && (
                            <p className="px-4 py-6 text-[13px] text-mute md:px-6" role="status">That unit isn’t here any more. Choose another from the tree.</p>
                        )}
                        {selection === null && (
                            <p className="px-4 py-6 text-[13px] text-mute md:px-6">No units yet. Make the first with New unit.</p>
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
                <ActionButton size="sm" onClick={() => setForm({ mode: 'create', parentId: unit ? treeParentOf(units ?? [], unit) : null })} icon={<i className="fa-solid fa-plus text-[10px]" />} className="max-md:min-h-11">
                    New unit
                </ActionButton>
            )}
        >
            {body()}
            {form && units && (
                <UnitForm
                    mode={form.mode}
                    initial={form.mode === 'edit' ? unitFormValues(bundleFor(form.id), formUnit) : unitFormValues(null, null)}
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
                    onMove={async (ids) => {
                        const res = await rpcAction('admin:bulk_assign_unit', { targetUserIds: ids, unitId: unit.id }) as { updated?: unknown; skipped?: unknown } | null;
                        await settle();
                        return { updated: Number(res?.updated ?? 0) || 0, skipped: Number(res?.skipped ?? 0) || 0 };
                    }}
                />
            )}
        </ConsolePage>
    );
}
