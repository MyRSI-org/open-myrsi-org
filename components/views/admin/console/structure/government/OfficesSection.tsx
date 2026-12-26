import React, { useEffect, useRef, useState } from 'react';
import { useData } from '../../../../../../contexts/DataContext';
import { useNotification } from '../../../../../../contexts/NotificationContext';
import type { GovBlock, GovList, GovStructure, GovStructureBranch, GovStructureOffice, GovVacancy } from '../../../../../../lib/governmentReads';
import type { GovernmentBranch } from '../../../../../../types';
import { ActionButton, Banner, EmptyChair, MemberChip } from '../../../../../shared/ui';
import { cx } from '../../../../../shared/ui/surface/cx';
import { emptyDays } from '../../../../../shared/ui/surface/governmentMeasure';
import AppointDialog from '../../../../government/office/AppointDialog';
import { canHandSeat, emptySinceOf } from '../../../../government/overview/overviewModel';
import { codeOf, dropAt, moveBy, refusalWords } from '../structureModel';
import BranchForm, { type BranchFormTarget } from './BranchForm';
import OfficeForm, { type OfficeFormTarget } from './OfficeForm';
import {
    branchSet, hasPower, movedSentence, officeFacts, officeSet, powersLine, reorderCall, type SiblingSet,
} from './governmentConsoleModel';
import { moveKeysWords } from '../../../../../../lib/readerKeys';

/**
 * Offices: the branches as groups in their order, each office a row with how it is filled, its seats and term, its seat
 * powers in words, its holders (the kit MemberChip) and its empty chairs (the kit EmptyChair, the days replayed from the
 * seat history, Vacant only when not known). Everything on it is the strict structure read (`gov_overview`), so a failed
 * read says so and an empty government is said only when the read succeeded.
 *
 * Order: a drag (the grip), Move up / Move down on the row, and ⌥↑ / ⌥↓ on a focused row all send the SAME call with the
 * order the page loaded (`baseIds`); a 409 STALE_LIST reads it again and says so. Each move is announced; an arrow
 * pressed keeps the focus on that arrow in the moved row (never on the next row's, under the pointer) and the row washes
 * once in the accent (folded under reduced motion). Acts, each on its own gate and hidden otherwise; make, change and
 * abolish a branch or an office (gov:admin, this page's gate; New office and New branch are the page header's);
 * gov:manage, gov:admin too for a seat with power, never where the server says the delegation rule refuses the viewer;
 * never Remove on your own seat). An office's name opens its record (where its by-election is called) for a viewer who
 * may open Government. Every refusal is the server's words, under its row.
 */
interface OfficesSectionProps {
    structure: GovStructure;
    vacancies: GovBlock<GovList<GovVacancy>>;
    /** The bundle's branches: each one's description (the strict structure read does not carry it). */
    bundleBranches: readonly GovernmentBranch[];
    /** The header asked for a new office or branch (null: nothing asked); `onAddClosed` when its form closes. */
    adding: 'office' | 'branch' | null;
    onAddClosed: () => void;
    /** Open an office's record in Government, for a viewer who may open it; null otherwise. */
    onOpenOffice: ((id: number) => void) | null;
    nowMs: number;
    can: { manage: boolean; admin: boolean };
    meId: number | null;
    /** The office whose form the address names (`item` = its id), when the structure has it; null: no form from the address. */
    editingId: number | null;
    /** Open an office's form (its id in the address) or close it (null). */
    onEdit: (id: number | null) => void;
    /** Read the structure (and the bundle) again after a write. */
    onChanged: () => Promise<void>;
    onRestructure: () => void;
}

const STALE_WORDS = 'The order changed while you were moving it. It was read again: try the move again.';

type DragState = { setKey: string; id: number } | null;
/** Where the focus goes once a move lands: the moved row, and the arrow that was pressed (null: the row itself). */
type Refocus = { row: string; control: 'up' | 'down' | null };

export default function OfficesSection({
    structure, vacancies, bundleBranches, adding, onAddClosed, onOpenOffice, nowMs, can, meId, editingId, onEdit, onChanged, onRestructure,
}: OfficesSectionProps) {
    const { rpcAction } = useData();
    const { addToast, confirm } = useNotification();
    const [pending, setPending] = useState<{ key: string; ids: number[] } | null>(null);
    const [busy, setBusy] = useState(false);
    const [notice, setNotice] = useState<string | null>(null);
    const [announce, setAnnounce] = useState('');
    const [errors, setErrors] = useState<Record<string, string>>({});
    const [drag, setDrag] = useState<DragState>(null);
    const [drop, setDrop] = useState<{ id: number; after: boolean } | null>(null);
    const [creating, setCreating] = useState<OfficeFormTarget | null>(null);
    const officeForm: OfficeFormTarget | null = editingId !== null
        ? { mode: 'edit', id: editingId }
        : creating ?? (adding === 'office' ? { mode: 'create', branchId: null } : null);
    const [branchFormOpen, setBranchFormOpen] = useState<BranchFormTarget | null>(null);
    const branchForm: BranchFormTarget | null = branchFormOpen ?? (adding === 'branch' ? { mode: 'create' } : null);
    const [appoint, setAppoint] = useState<GovStructureOffice | null>(null);
    const refocusRef = useRef<Refocus | null>(null);
    const rootRef = useRef<HTMLDivElement>(null);
    const closeOfficeForm = () => { if (editingId !== null) onEdit(null); else setCreating(null); if (adding === 'office') onAddClosed(); };
    const closeBranchForm = () => { setBranchFormOpen(null); if (adding === 'branch') onAddClosed(); };

    // A pending move draws in its new order until the server's answer lands.
    const ordered = <T extends { id: number }>(key: string, rows: readonly T[]): T[] => {
        if (pending?.key !== key) return [...rows];
        const at = new Map(pending.ids.map((id, i) => [id, i]));
        return [...rows].sort((a, b) => (at.get(a.id) ?? 1e9) - (at.get(b.id) ?? 1e9));
    };
    const branches = ordered('branches', structure.branches);

    // Once a move has landed (or drawn in its new order): focus follows the moved row, onto the arrow that was pressed (or
    // the other one when it can no longer move that way), so a second press moves the SAME office; the row washes once.
    useEffect(() => {
        const want = refocusRef.current;
        if (!want) return;
        refocusRef.current = null;
        const row = rootRef.current?.querySelector(`[data-reorder-row="${want.row}"]`);
        if (!(row instanceof HTMLElement)) return;
        const own = (testId: string) => Array.from(row.querySelectorAll<HTMLElement>(`[data-testid="${testId}"]`))
            .find((b) => b.closest('[data-reorder-row]') === row) ?? null;
        const up = own('gov-move-up');
        const down = own('gov-move-down');
        const target = want.control === 'up' ? up ?? down : want.control === 'down' ? down ?? up : null;
        (target ?? row).focus();
        // One accent wash (lg-row-new: folded under the device setting and data-motion="reduce" by the global rule).
        row.classList.remove('lg-row-new');
        void row.offsetWidth;
        row.classList.add('lg-row-new');
        row.setAttribute('data-moved', '');
    }, [structure, pending]);

    const setError = (key: string, words: string | null) => setErrors((e) => {
        const next = { ...e };
        if (words === null) delete next[key]; else next[key] = words;
        return next;
    });

    const reorder = async (set: SiblingSet, next: number[], movedId: number, name: string, refocus: Refocus | null) => {
        if (busy) return;
        if (refocus) refocusRef.current = refocus;
        setPending({ key: set.key, ids: next });
        setBusy(true);
        setNotice(null);
        const { action, payload } = reorderCall(set, next);
        try {
            await rpcAction(action, payload);
            setAnnounce(movedSentence(name, next.indexOf(movedId) + 1, next.length));
            await onChanged();
        } catch (err) {
            if (codeOf(err) === 'STALE_LIST') {
                setNotice(refusalWords(err, STALE_WORDS));
                await onChanged();
            } else {
                addToast('The new order was not saved', null, '', { variant: 'error', description: refusalWords(err, 'Try again.') });
            }
        } finally {
            setPending(null);
            setBusy(false);
        }
    };

    const move = (set: SiblingSet, id: number, name: string, step: -1 | 1, refocus: Refocus) => {
        const shown = pending?.key === set.key ? pending.ids : set.ids;
        const next = moveBy(shown, id, step);
        if (next) void reorder({ ...set, ids: shown }, next, id, name, refocus);
    };

    // -- Drag: the accelerator for the same order (only within one sibling set) --
    const handleDragOver = (e: React.DragEvent, set: SiblingSet) => {
        if (!drag || drag.setKey !== set.key) return;
        const row = (e.target instanceof Element ? e.target : null)?.closest(`[data-set-key="${set.key}"][data-row-id]`);
        const target = row ? Number(row.getAttribute('data-row-id')) : NaN;
        if (!Number.isFinite(target) || target === drag.id) { setDrop(null); return; }
        const rect = row?.getBoundingClientRect();
        const after = rect ? e.clientY - rect.top > rect.height / 2 : false;
        e.preventDefault();
        e.stopPropagation();
        e.dataTransfer.dropEffect = 'move';
        if (drop?.id !== target || drop.after !== after) setDrop({ id: target, after });
    };
    const handleDrop = (e: React.DragEvent, set: SiblingSet, nameOf: (id: number) => string) => {
        if (!drag || drag.setKey !== set.key) return;
        e.preventDefault();
        e.stopPropagation();
        const from = drag.id;
        const target = drop?.id ?? null;
        const after = drop?.after ?? false;
        setDrag(null);
        setDrop(null);
        if (target === null) return;
        const next = dropAt(set.ids, from, target, after);
        if (next) void reorder(set, next, from, nameOf(from), null);
    };
    const handleRowKey = (e: React.KeyboardEvent, set: SiblingSet, id: number, name: string, rowKey: string) => {
        if (!e.altKey || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return;
        if (e.target !== e.currentTarget || busy) return;
        e.preventDefault();
        move(set, id, name, e.key === 'ArrowUp' ? -1 : 1, { row: rowKey, control: null });
    };

    // Abolish is quiet until it is pointed at (the trash glyph turns risk); its name says what it abolishes.
    const abolishButton = (name: string, onClick: () => void, testId: string) => (
        <button
            type="button"
            onClick={onClick}
            aria-label={`Abolish ${name}`}
            title="Abolish"
            className="inline-flex size-8 items-center justify-center rounded-md text-faint transition-colors hover:bg-risk/10 hover:text-risk max-md:size-11 outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-accent-line"
            data-testid={testId}
        >
            <i className="fa-solid fa-trash-can text-[11px]" aria-hidden="true" />
        </button>
    );

    const grip = (setKey: string, id: number, name: string) => (
        <span
            draggable={!busy}
            onDragStart={(e) => { setDrag({ setKey, id }); e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', name); }}
            onDragEnd={() => { setDrag(null); setDrop(null); }}
            title={busy ? undefined : 'Drag to move it'}
            data-testid="gov-drag-handle"
            className={cx('inline-flex size-6 flex-none items-center justify-center rounded text-faint max-md:hidden', !busy && 'cursor-grab hover:text-ink active:cursor-grabbing')}
        >
            <i className="fa-solid fa-grip-vertical text-[11px]" aria-hidden="true" />
            <span className="sr-only">{`Drag ${name} to move it, or use Move up and Move down`}</span>
        </span>
    );

    const moveButtons = (set: SiblingSet, id: number, name: string, rowKey: string) => {
        const shown = pending?.key === set.key ? pending.ids : set.ids;
        const at = shown.indexOf(id);
        return (
            // Two fixed slots, so every row's other acts line up whether it can move one way or both.
            <span className="grid flex-none grid-cols-2 items-center gap-0.5 md:w-[68px]" role="group" aria-label={`Move ${name}`}>
                {at > 0 ? (
                    <button type="button" aria-disabled={busy || undefined} onClick={() => move(set, id, name, -1, { row: rowKey, control: 'up' })} aria-label={`Move ${name} up`} className="inline-flex size-8 items-center justify-center rounded-md text-faint hover:bg-ghost hover:text-ink max-md:size-11 outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-accent-line" data-testid="gov-move-up">
                        <i className="fa-solid fa-arrow-up text-[10px]" aria-hidden="true" />
                    </button>
                ) : <span aria-hidden="true" />}
                {at >= 0 && at < shown.length - 1 && (
                    <button type="button" aria-disabled={busy || undefined} onClick={() => move(set, id, name, 1, { row: rowKey, control: 'down' })} aria-label={`Move ${name} down`} className="inline-flex size-8 items-center justify-center rounded-md text-faint hover:bg-ghost hover:text-ink max-md:size-11 outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-accent-line" data-testid="gov-move-down">
                        <i className="fa-solid fa-arrow-down text-[10px]" aria-hidden="true" />
                    </button>
                )}
            </span>
        );
    };

    // -- Writes --
    const abolishOffice = async (o: GovStructureOffice) => {
        const ok = await confirm({
            title: `Abolish ${o.name}?`,
            message: 'If it was never used it is deleted. Otherwise it stays on the record as abolished, and its elections that have not reached the vote are cancelled.',
            confirmText: 'Abolish',
            variant: 'danger',
        });
        if (!ok) return;
        setError(`office:${o.id}`, null);
        try {
            const res = await rpcAction('gov:delete_position', { positionId: o.id }) as { outcome?: string } | null;
            addToast(res?.outcome === 'deleted' ? `Deleted ${o.name}` : `Abolished ${o.name}`, null, '', {
                variant: 'success',
                description: res?.outcome === 'deleted' ? 'It was never used.' : 'Its history is kept.',
            });
            await onChanged();
        } catch (err) {
            setError(`office:${o.id}`, refusalWords(err, 'The office was not abolished. Try again.'));
        }
    };
    const abolishBranch = async (b: GovStructureBranch) => {
        const ok = await confirm({
            title: `Abolish ${b.name}?`,
            message: 'If it never held an office it is deleted. Otherwise it stays on the record as abolished.',
            confirmText: 'Abolish',
            variant: 'danger',
        });
        if (!ok) return;
        setError(`branch:${b.id}`, null);
        try {
            const res = await rpcAction('gov:delete_branch', { branchId: b.id }) as { outcome?: string } | null;
            addToast(res?.outcome === 'deleted' ? `Deleted ${b.name}` : `Abolished ${b.name}`, null, '', { variant: 'success' });
            await onChanged();
        } catch (err) {
            setError(`branch:${b.id}`, refusalWords(err, 'The branch was not abolished. Try again.'));
        }
    };
    const removeHolder = async (o: GovStructureOffice, holderId: number, name: string) => {
        const ok = await confirm({ title: `Remove ${name} from ${o.name}?`, message: 'Their seat ends now. The office history reads Removed.', confirmText: 'Remove', variant: 'danger' });
        if (!ok) return;
        setError(`office:${o.id}`, null);
        try {
            await rpcAction('gov:remove_holder', { holderId });
            addToast(`${name} no longer holds ${o.name}`, null, '', { variant: 'success' });
            await onChanged();
        } catch (err) {
            setError(`office:${o.id}`, refusalWords(err, 'They were not removed. Try again.'));
        }
    };

    const empty = structure.branches.length === 0 && structure.unbranched.length === 0;
    const bSet = branchSet(structure);

    const officeRow = (o: GovStructureOffice, set: SiblingSet) => {
        const rowKey = `office:${o.id}`;
        const held = o.holders.length;
        const emptySeats = Math.max(0, o.maxHolders - held);
        const since = emptySinceOf(vacancies, o.id);
        const days = emptyDays(since && since.length > 0 ? since[0] : null, nowMs);
        const powers = o.powers ? powersLine(o.powers) : undefined;
        const mayAppoint = emptySeats > 0 && canHandSeat(can, { apex: o.apex, mayHandSeat: o.mayHandSeat });
        const mayRemove = canHandSeat(can, { apex: o.apex });
        return (
            <li
                key={o.id}
                data-row-id={o.id}
                data-set-key={set.key}
                data-reorder-row={rowKey}
                tabIndex={0}
                aria-label={o.name}
                aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown"
                onKeyDown={(e) => handleRowKey(e, set, o.id, o.name, rowKey)}
                className={cx(
                    'group/row border-b border-line-2 px-3 py-3 last:border-b-0 outline-hidden focus-visible:bg-panel-2 focus-visible:shadow-[inset_2px_0_0_var(--sf-accent)] md:px-4',
                    drop?.id === o.id && drag?.setKey === set.key && (drop.after ? 'shadow-[inset_0_-2px_0_var(--sf-accent)]' : 'shadow-[inset_0_2px_0_var(--sf-accent)]'),
                    drag?.id === o.id && drag.setKey === set.key && 'opacity-50',
                )}
                data-testid="gov-office-row"
            >
                {/* On a phone the acts take their own line under the office; from md they sit at its right. */}
                <div className="flex flex-wrap items-start gap-x-2.5 gap-y-2">
                    {grip(set.key, o.id, o.name)}
                    <span className="mt-0.5 flex size-8 flex-none items-center justify-center rounded-lg border border-line bg-panel-2 text-accent">
                        <i className={cx(o.icon || 'fa-solid fa-user', 'text-[12px]')} aria-hidden="true" />
                    </span>
                    <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                            {onOpenOffice
                                ? (
                                    <button
                                        type="button"
                                        onClick={() => onOpenOffice(o.id)}
                                        className="text-left text-[14px] font-semibold text-ink underline-offset-2 hover:underline focus-visible:underline outline-hidden"
                                        title="Open its record"
                                        data-testid="gov-office-open"
                                    >
                                        {o.name}
                                    </button>
                                )
                                : <span className="text-[14px] font-semibold text-ink">{o.name}</span>}
                            <span className="text-[12px] text-mute" data-testid="gov-office-facts">{officeFacts(o)}</span>
                        </div>
                        <p className={cx('mt-0.5 text-[12.5px]', powers ? 'text-ink-2' : 'text-faint')} data-testid="gov-office-powers">
                            {powers === undefined ? 'Its seat powers couldn\'t be checked.' : powers ?? 'No seat powers: a title.'}
                        </p>
                        {(held > 0 || emptySeats > 0) && (
                            <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-2" data-testid="gov-office-seats">
                                {o.holders.map((h) => (
                                    <span key={h.holderId} className="inline-flex min-w-0 items-center gap-1.5">
                                        <MemberChip userId={h.person?.id} person={h.person ? { id: h.person.id, name: h.person.name, avatarUrl: h.person.avatarUrl } : null} density="inline" />
                                        {mayRemove && h.person?.id !== meId && (
                                            <button
                                                type="button"
                                                onClick={() => void removeHolder(o, h.holderId, h.person?.name ?? 'This member')}
                                                aria-label={`Remove ${h.person?.name ?? 'this member'} from ${o.name}`}
                                                title="Remove from the office"
                                                className="inline-flex size-7 flex-none items-center justify-center rounded-md text-faint transition-colors hover:bg-ghost hover:text-risk max-md:size-11 outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-accent-line"
                                                data-testid="gov-remove-holder"
                                            >
                                                <i className="fa-solid fa-xmark text-[11px]" aria-hidden="true" />
                                            </button>
                                        )}
                                    </span>
                                ))}
                                {emptySeats > 0 && (
                                    <EmptyChair
                                        office={o.name}
                                        days={days}
                                        size="compact"
                                        label={emptySeats === 1 ? (o.maxHolders === 1 ? 'Vacant' : 'One seat empty') : `${emptySeats} seats empty`}
                                    />
                                )}
                            </div>
                        )}
                        {errors[rowKey] && <p role="alert" className="mt-2 text-[12.5px] text-risk" data-testid="gov-row-error">{errors[rowKey]}</p>}
                    </div>
                    <div className="flex w-full flex-wrap items-center gap-1 max-md:pl-[42px] md:w-auto md:flex-none md:justify-end">
                        {mayAppoint && (
                            <ActionButton size="sm" variant="ghost" onClick={() => setAppoint(o)} className="max-md:min-h-11" data-testid="gov-appoint">Appoint</ActionButton>
                        )}
                        <ActionButton size="sm" variant="ghost" onClick={() => onEdit(o.id)} className="max-md:min-h-11" data-testid="gov-edit-office">Edit</ActionButton>
                        {abolishButton(o.name, () => void abolishOffice(o), 'gov-abolish-office')}
                        {moveButtons(set, o.id, o.name, rowKey)}
                    </div>
                </div>
            </li>
        );
    };

    const officeList = (offices: readonly GovStructureOffice[], set: SiblingSet) => {
        const rows = ordered(set.key, offices);
        const names = new Map(rows.map((o) => [o.id, o.name]));
        return rows.length === 0
            ? <p className="px-4 py-3 text-[12.5px] text-mute">No offices in it yet.</p>
            : (
                <ul onDragOver={(e) => handleDragOver(e, set)} onDrop={(e) => handleDrop(e, set, (id) => names.get(id) ?? 'The office')} aria-label="Offices, in order">
                    {rows.map((o) => officeRow(o, set))}
                </ul>
            );
    };

    return (
        <div ref={rootRef} className="flex flex-col gap-4" data-testid="gov-offices">
            <p className="sr-only" aria-live="polite" data-testid="gov-announce">{announce}</p>

            {notice && <Banner tone="warn" variant="boxed" title={notice} data-testid="gov-stale" />}

            {empty ? (
                <div className="rounded-xl border border-dashed border-line-strong px-5 py-10 text-center" data-testid="gov-offices-empty">
                    <i className="fa-solid fa-sitemap mb-3 text-[22px] text-faint" aria-hidden="true" />
                    <p className="text-[15px] font-semibold text-ink">No offices are set up</p>
                    <p className="mx-auto mt-1 max-w-[460px] text-[13px] text-mute">Add a branch and its offices from the header, or start from one of the shapes.</p>
                    <div className="mt-4 flex flex-wrap justify-center gap-2">
                        <ActionButton size="sm" variant="ghost" onClick={onRestructure} icon={<i className="fa-solid fa-shapes text-[10px]" aria-hidden="true" />} className="max-md:min-h-11">Start from a shape</ActionButton>
                    </div>
                </div>
            ) : (
                <div onDragOver={(e) => handleDragOver(e, bSet)} onDrop={(e) => handleDrop(e, bSet, (id) => structure.branches.find((b) => b.id === id)?.name ?? 'The branch')} className="flex flex-col gap-4">
                    {branches.map((b, i) => {
                        const rowKey = `branch:${b.id}`;
                        const set = officeSet(structure, b.id);
                        const powerful = b.offices.filter((o) => o.powers && hasPower(o.powers)).length;
                        return (
                            <section
                                key={b.id}
                                aria-label={b.name}
                                className={cx(
                                    'sf-enter overflow-hidden rounded-xl border border-line bg-panel',
                                    drop?.id === b.id && drag?.setKey === 'branches' && (drop.after ? 'shadow-[0_2px_0_var(--sf-accent)]' : 'shadow-[0_-2px_0_var(--sf-accent)]'),
                                    drag?.setKey === 'branches' && drag.id === b.id && 'opacity-50',
                                )}
                                style={{ '--sf-stagger': `${Math.min(i, 10) * 22}ms` } as React.CSSProperties}
                                data-row-id={b.id}
                                data-set-key="branches"
                                data-testid="gov-branch-group"
                            >
                                <div
                                    tabIndex={0}
                                    data-reorder-row={rowKey}
                                    aria-label={`${b.name}, branch`}
                                    aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown"
                                    onKeyDown={(e) => handleRowKey(e, bSet, b.id, b.name, rowKey)}
                                    className="flex flex-wrap items-center gap-2.5 border-b border-line-2 bg-panel-2/60 px-3 py-2.5 outline-hidden focus-visible:shadow-[inset_2px_0_0_var(--sf-accent)] md:px-4"
                                >
                                    {grip('branches', b.id, b.name)}
                                    <i className={cx(b.icon || 'fa-solid fa-building-columns', 'text-[13px] text-accent')} aria-hidden="true" />
                                    <h3 className="min-w-0 text-[14.5px] font-semibold text-ink">{b.name}</h3>
                                    {b.branchType !== 'Custom' && b.branchType.toLowerCase() !== b.name.toLowerCase() && <span className="text-[12px] text-mute">{b.branchType}</span>}
                                    <span className="text-[12px] text-mute" data-testid="gov-branch-facts">{`${b.offices.length} ${b.offices.length === 1 ? 'office' : 'offices'}${powerful > 0 ? ` · ${powerful} with powers` : ''}`}</span>
                                    <span className="flex w-full flex-wrap items-center gap-1 md:ml-auto md:w-auto">
                                        <ActionButton size="sm" variant="ghost" onClick={() => setCreating({ mode: 'create', branchId: b.id })} icon={<i className="fa-solid fa-plus text-[10px]" aria-hidden="true" />} className="max-md:min-h-11" data-testid="gov-add-office">Add office</ActionButton>
                                        <ActionButton size="sm" variant="ghost" onClick={() => setBranchFormOpen({ mode: 'edit', branch: b, description: bundleBranches.find((x) => x.id === b.id)?.description ?? (bundleBranches.some((x) => x.id === b.id) ? '' : null) })} className="max-md:min-h-11" data-testid="gov-edit-branch">Edit</ActionButton>
                                        {abolishButton(b.name, () => void abolishBranch(b), 'gov-abolish-branch')}
                                        {moveButtons(bSet, b.id, b.name, rowKey)}
                                    </span>
                                    {errors[rowKey] && <p role="alert" className="basis-full text-[12.5px] text-risk" data-testid="gov-row-error">{errors[rowKey]}</p>}
                                </div>
                                {officeList(b.offices, set)}
                            </section>
                        );
                    })}
                    {structure.unbranched.length > 0 && (
                        <section aria-label="Offices in no branch" className="overflow-hidden rounded-xl border border-line bg-panel" data-testid="gov-unbranched">
                            <div className="flex items-center gap-2.5 border-b border-line-2 bg-panel-2/60 px-3 py-2.5 md:px-4">
                                <i className="fa-solid fa-circle-nodes text-[13px] text-faint" aria-hidden="true" />
                                <h3 className="text-[14.5px] font-semibold text-ink">Offices in no branch</h3>
                            </div>
                            {officeList(structure.unbranched, officeSet(structure, null))}
                        </section>
                    )}
                    {/* How to change the order, said once at the foot (as Ranks and Units say it), only with something to order. */}
                    <p className="text-[12px] leading-[1.5] text-faint" data-testid="gov-order-hint">
                        <span className="md:hidden">Use the arrows on a branch or an office to change the order members see.</span>
                        <span className="max-md:hidden">Drag a branch or an office, use its arrows, or press {moveKeysWords()} on it to change the order members see.</span>
                    </p>
                </div>
            )}

            {officeForm && (
                <OfficeForm
                    target={officeForm}
                    structure={structure}
                    onClose={closeOfficeForm}
                    onSaved={async () => { closeOfficeForm(); await onChanged(); }}
                />
            )}
            {branchForm && (
                <BranchForm target={branchForm} onClose={closeBranchForm} onSaved={async () => { closeBranchForm(); await onChanged(); }} />
            )}
            {appoint && (
                <AppointDialog
                    office={{ id: appoint.id, name: appoint.name }}
                    holderIds={appoint.holders.map((h) => h.person?.id).filter((id): id is number => typeof id === 'number')}
                    onClose={() => setAppoint(null)}
                    onDone={() => { setAppoint(null); void onChanged(); }}
                />
            )}
        </div>
    );
}
