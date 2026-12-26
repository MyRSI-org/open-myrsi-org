import React, { useMemo, useRef, useState } from 'react';
import { LogisticsCategory, type HydratedOperation, type OperationLogEntry, type OperationLogisticsItem } from '../../../../types';
import { ActionButton, Field, MonoLabel, Select, TextInput } from '../../../shared/ui';
import AutoField from '../../../shared/ui/surface/AutoField';
import { FieldSaveGroupContext, useDoneOnceSaved } from '../../../shared/ui/surface/fieldSaveGroup';
import { cx } from '../../../shared/ui/surface/cx';
import { useData } from '../../../../contexts/DataContext';
import { opRefusalOf } from '../../../../lib/operations/refusal';
import SeatBoard from '../seats/SeatBoard';
import RosterPanel from '../roster/RosterPanel';
import LedgerPayout from '../debrief/LedgerPayout';
import { announceDetailChanged } from '../debrief/debriefClient';
import type { OpAbilities } from '../shell/shellModel';
import { LoggedOrders } from './MissionSituation';
import { LOGISTICS_ICONS, logisticsProgress } from './planModel';
import { FOCUS, PlanSectionCard } from './planParts';
import { OrbatCard } from './OrbatCard';
import { PickField, RowRefusal } from './inPlace';
import { opFieldWrite, useOpPaint } from './inPlaceWrite';

const PANEL = 'scroll-mt-28 rounded-[13px] border border-line bg-panel px-[21px] py-[19px] outline-hidden @min-[40rem]:px-6';

/**
 * A · Admin & Logistics: the roster is the spine (everyone who said I'm in, seated or not; Maybe and Can't in their
 * own short lists), then the seats (claim, ask, seat someone; seats added while it runs), logistics, and the staff's
 * ledger. It stays editable while the operation runs; after the close only the debrief writes. Joining, Maybe and
 * Can't are the intent bar's (one place to answer).
 */
export function AdminSection({ operation, abilities, orders, timeZone }: {
    operation: HydratedOperation;
    abilities: OpAbilities;
    orders: readonly OperationLogEntry[];
    timeZone?: string | null;
}) {
    const onRoster = abilities.onRoster || (operation.participants ?? []).some((p) => p.userId === abilities.meId && !p.timeLeft);
    return (
        <div className="flex flex-col gap-4" data-testid="admin-section">
            <RosterPanel operation={operation} abilities={abilities} />
            <section id="seats" data-op-home="seats" aria-label="Ships and seats" tabIndex={-1} className={PANEL}>
                <SeatBoard operation={operation} mode="plan" />
            </section>
            {/* The attached diagram, read-only, only for a fleet reader the operation's projection admits in full. */}
            <OrbatCard operation={operation} />
            <div className={PANEL} data-testid="admin-logistics">
                <LogisticsPanel operation={operation} abilities={abilities} onRoster={onRoster} />
            </div>
            {abilities.staff && abilities.host && operation.tracksUec && !abilities.concluded && (
                <PlanSectionCard id="ledger" home="ledger" title="Ledger & payout">
                    <LedgerPayout operation={operation} />
                </PlanSectionCard>
            )}
            {orders.length > 0 && (
                <div className={cx(PANEL, '[&>div]:mt-0 [&>div]:border-t-0 [&>div]:pt-0')}><LoggedOrders orders={orders} timeZone={timeZone} /></div>
            )}
        </div>
    );
}

// ── Logistics ────────────────────────────────────────────────────────────────────────────────────

const CATEGORY_WORDS: Readonly<Record<string, string>> = Object.freeze({
    ammo: 'Ammunition', medical: 'Medical', transport: 'Transport', fuel: 'Fuel', general: 'General',
});

const KIND_OPTIONS = Object.values(LogisticsCategory).map((c) => ({ value: c as string, label: CATEGORY_WORDS[c] ?? c }));
const NAME_MAX = 120;
const NOTES_MAX = 300;
const QUANTITY_MAX = 9999;

/** The group a need is drawn in. */
const kindOf = (i: OperationLogisticsItem): string => i.category || 'general';

/** What a need's act paints until the next read: more brought, or the need gone. */
export type NeedPaint = { filled: number } | { gone: true };

function LogisticsPanel({ operation, abilities, onRoster }: { operation: HydratedOperation; abilities: OpAbilities; onRoster: boolean }) {
    const { rpcAction } = useData();
    const paint = useOpPaint<NeedPaint>(operation, rpcAction);
    const items = useMemo(() => (operation.logistics ?? []).flatMap((i): OperationLogisticsItem[] => {
        const p = paint.pending.get(`need:${i.id}`);
        if (p && 'gone' in p) return [];
        return [p && 'filled' in p ? { ...i, quantityFulfilled: p.filled } : i];
    }), [operation.logistics, paint.pending]);
    const write = opFieldWrite(operation.id, rpcAction);
    const [adding, setAdding] = useState(false);
    // The open need stays in the group it was opened in until Done, so a new kind never moves the fields being typed in.
    const [open, setOpen] = useState<{ id: number; category: string } | null>(null);
    // A need is changed until the operation concludes, as it is added; its Remove stays the plan's.
    const canEdit = abilities.staff && !abilities.concluded;
    if (!canEdit && open !== null) setOpen(null);
    const pct = logisticsProgress(items);
    // Filling a need is a live write (until the operation concludes): anyone on the roster, or the staff.
    const canFill = !abilities.concluded && (onRoster || abilities.staff);
    // Each press paints at once; a second waits behind the first and paints from what the first painted.
    const fill = (item: OperationLogisticsItem, quantity: number) => paint.run(`need:${item.id}`, { filled: item.quantityFulfilled + quantity }, 'operation:fulfill_logistics', { itemId: item.id, quantity });
    const remove = (item: OperationLogisticsItem) => { void paint.run(`need:${item.id}`, { gone: true }, 'operation:delete_logistics', { itemId: item.id }); };
    const groups = Object.values(LogisticsCategory)
        .map((c) => ({ category: c as string, items: items.filter((i) => (i.id === open?.id ? open.category : kindOf(i)) === c) }))
        .filter((g) => g.items.length > 0);
    return (
        <section id="logistics" data-op-home="logistics" aria-labelledby="logistics-heading" className="scroll-mt-28">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
                <h3 id="logistics-heading" className="text-[14px] font-semibold text-accent">Logistics</h3>
                {items.length > 0 && <MonoLabel size="sm" tone="faint" className="tracking-[0.08em]">{pct}% filled</MonoLabel>}
                <span className="flex-1" aria-hidden="true" />
                {canEdit && !adding && (
                    <ActionButton variant="ghost" size="sm" icon={<i className="fa-solid fa-plus" />} onClick={() => setAdding(true)}>Add a need</ActionButton>
                )}
            </div>
            {items.length === 0 && !adding ? (
                <p className="mt-3 text-[12.5px] text-dim">Nothing to bring is listed.</p>
            ) : (
                <div className="mt-3 flex flex-col gap-4">
                    {groups.map((g) => (
                        <div key={g.category}>
                            <MonoLabel as="h4" size="xs" weight="bold" tone="faint" className="tracking-[0.14em]">
                                <i className={cx('fa-solid mr-1.5', LOGISTICS_ICONS[g.category] ?? LOGISTICS_ICONS.general)} aria-hidden="true" />
                                {CATEGORY_WORDS[g.category] ?? g.category}
                            </MonoLabel>
                            <ul className="mt-2 flex flex-col gap-1.5">
                                {g.items.map((item) => (item.id === open?.id ? (
                                    <li key={item.id} className="rounded-[10px] border border-accent-line bg-ground px-3.5 py-3" data-testid="need-open">
                                        <NeedFields item={item} write={write} onDone={() => setOpen(null)} />
                                    </li>
                                ) : (
                                    <LogisticsRow key={item.id} item={item} canFill={canFill} canDelete={abilities.editOrder} refusal={paint.refusals.get(`need:${item.id}`)}
                                        onFill={(quantity) => fill(item, quantity)} onEdit={canEdit ? () => setOpen({ id: item.id, category: kindOf(item) }) : undefined} onDelete={() => remove(item)} />
                                )))}
                            </ul>
                        </div>
                    ))}
                </div>
            )}
            {adding && <NewNeedRow operationId={operation.id} onClose={() => setAdding(false)} />}
        </section>
    );
}

const ROW_ICON = cx('size-7 grid shrink-0 place-items-center rounded-md text-dim hover:bg-ghost', FOCUS);

function LogisticsRow({ item, canFill, canDelete, refusal, onFill, onEdit, onDelete }: {
    item: OperationLogisticsItem; canFill: boolean; canDelete: boolean; refusal?: string;
    onFill: (quantity: number) => Promise<{ ok: boolean }>; onEdit?: () => void; onDelete: () => void;
}) {
    const [amount, setAmount] = useState('');
    const [badAmount, setBadAmount] = useState<string | null>(null);
    const left = item.quantityNeeded - item.quantityFulfilled;
    // Several at once, in one write: from 1 to what is still needed (as painted), said in the row otherwise.
    const bring = () => {
        const text = amount.trim();
        const n = /^\d+$/.test(text) ? Number(text) : 0;
        if (n < 1 || n > left) { setBadAmount(`Enter a whole number from 1 to ${left.toLocaleString('en-GB')}.`); return; }
        setAmount('');
        setBadAmount(null);
        // Refused, it goes back in the box to be sent again, unless another was typed meanwhile.
        void onFill(n).then((r) => { if (!r.ok) setAmount((now) => (now === '' ? text : now)); });
    };
    const pct = item.quantityNeeded > 0 ? Math.min(100, Math.round((item.quantityFulfilled / item.quantityNeeded) * 100)) : 0;
    const done = item.quantityFulfilled >= item.quantityNeeded;
    return (
        <li className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-[10px] border border-line bg-ground px-3.5 py-2.5 min-w-0">
            <div className="min-w-0 flex-1 basis-40">
                <div className="flex items-baseline gap-2 min-w-0">
                    <span className="min-w-0 truncate text-[13px] font-semibold text-ink">{item.itemName}</span>
                    <span className="font-mono text-[10.5px] tabular-nums text-dim">{item.quantityFulfilled}/{item.quantityNeeded}</span>
                </div>
                <span className="mt-1.5 block h-1 max-w-[220px] rounded-full bg-well overflow-hidden" aria-hidden="true">
                    <span className={cx('block h-full rounded-full motion-safe:transition-[width] duration-300', done ? 'bg-ok' : 'bg-accent')} style={{ width: `${pct}%` }} />
                </span>
                {item.notes && <p className="mt-1 text-[11.5px] text-dim break-words">{item.notes}</p>}
                <RowRefusal words={(canFill && left > 1 ? badAmount : null) ?? refusal} className="mt-1" />
            </div>
            {canFill && !done && (
                <ActionButton variant="ok" size="sm" onClick={() => { setBadAmount(null); void onFill(1); }} aria-label={`I'm bringing one: ${item.itemName}`}>+1</ActionButton>
            )}
            {canFill && left > 1 && (
                <form className="flex items-center gap-1.5" onSubmit={(e) => { e.preventDefault(); bring(); }}>
                    <span className="block w-[72px]">
                        <TextInput type="text" inputMode="numeric" autoComplete="off" value={amount} maxLength={4} placeholder={`1-${left}`} aria-invalid={badAmount ? true : undefined}
                            aria-label={`How many I'm bringing: ${item.itemName}`} onChange={(e) => { setAmount(e.target.value); setBadAmount(null); }} />
                    </span>
                    <ActionButton type="submit" variant="ok" size="sm" aria-label={`Bring that many: ${item.itemName}`}>Bring</ActionButton>
                </form>
            )}
            {(onEdit || canDelete) && (
                <span className="flex items-center gap-1">
                    {onEdit && (
                        <button type="button" onClick={onEdit} aria-label={`Edit ${item.itemName}`} className={cx(ROW_ICON, 'hover:text-ink')}>
                            <i className="fa-solid fa-pen text-[11px]" aria-hidden="true" />
                        </button>
                    )}
                    {canDelete && (
                        <button type="button" onClick={onDelete} aria-label={`Remove ${item.itemName}`} className={cx(ROW_ICON, 'hover:text-risk')}>
                            <i className="fa-solid fa-xmark text-[11px]" aria-hidden="true" />
                        </button>
                    )}
                </span>
            )}
        </li>
    );
}

/**
 * A need open in place: each field saves itself as it is left, never on a pause (while the operation runs each save is a log
 * line everyone reads), its kind as picked. How many never goes below what is already brought; the server holds the same.
 */
function NeedFields({ item, write, onDone }: { item: OperationLogisticsItem; write: ReturnType<typeof opFieldWrite>; onDone: () => void }) {
    const record = `need:${item.id}`;
    const update = (data: Record<string, unknown>) => write('operation:update_logistics', { itemId: item.id, data });
    const row = useDoneOnceSaved(onDone);
    return (
        <FieldSaveGroupContext value={row.report}>
            <div className="flex flex-col gap-3">
                <div className="grid gap-3 grid-cols-[minmax(0,1fr)_144px]">
                    <AutoField label="What" record={record} value={item.itemName} maxLength={NAME_MAX} required sendOn="leave"
                        send={(text) => (text.trim() ? update({ itemName: text.trim() }) : Promise.reject(new Error('Name what is needed.')))} />
                    <AutoField kind="number" integer min={Math.max(1, item.quantityFulfilled)} max={QUANTITY_MAX} label="How many" record={record} value={item.quantityNeeded} required
                        hint={item.quantityFulfilled > 0 ? `${item.quantityFulfilled} brought` : undefined} send={(quantityNeeded: number) => update({ quantityNeeded })} />
                </div>
                <div className="grid gap-3 sm:grid-cols-2">
                    <PickField label="Kind" record={record} value={item.category || LogisticsCategory.General} options={KIND_OPTIONS} send={(category) => update({ category })} />
                    <AutoField label="Notes" record={record} value={item.notes ?? ''} maxLength={NOTES_MAX} sendOn="leave" send={(text) => update({ notes: text.trim() || null })} />
                </div>
                <div className="flex justify-end">
                    <ActionButton variant="ghost" size="sm" onClick={row.done}>Done</ActionButton>
                </div>
            </div>
        </FieldSaveGroupContext>
    );
}

/**
 * Add a need as a new row of the list: what, how many, its kind and a note, with its create button (Add). The refusal is said
 * in the row; Esc or Cancel leaves it unwritten.
 */
export function NewNeedRow({ operationId, onClose }: { operationId: string; onClose: () => void }) {
    const { rpcAction } = useData();
    const [name, setName] = useState('');
    const [qty, setQty] = useState('1');
    const [category, setCategory] = useState<string>(LogisticsCategory.General);
    const [notes, setNotes] = useState('');
    const [error, setError] = useState<string | null>(null);
    const [busy, setBusy] = useState(false);
    const nameRef = useRef<HTMLInputElement>(null);
    const save = async () => {
        if (!name.trim()) { setError('Name what is needed.'); nameRef.current?.focus(); return; }
        setBusy(true);
        setError(null);
        try {
            await rpcAction('operation:add_logistics', { operationId, data: { itemName: name.trim(), quantityNeeded: Math.max(1, parseInt(qty, 10) || 1), category, notes: notes.trim() || undefined } });
            announceDetailChanged(operationId);
            onClose();
        } catch (e) {
            setError(opRefusalOf(e).message);
        } finally {
            setBusy(false);
        }
    };
    return (
        <form
            aria-label="A new need"
            data-testid="new-need"
            className="mt-3 flex flex-col gap-3 rounded-[10px] border border-dashed border-accent-line bg-ground px-3.5 py-3"
            onSubmit={(e) => { e.preventDefault(); void save(); }}
            onKeyDown={(e) => { if (e.key === 'Escape' && !busy) { e.preventDefault(); e.stopPropagation(); onClose(); } }}
        >
            <div className="grid gap-3 grid-cols-[minmax(0,1fr)_96px]">
                <Field label="What" required error={error}>
                    <TextInput ref={nameRef} autoFocus value={name} onChange={(e) => { setName(e.target.value); setError(null); }} maxLength={NAME_MAX} placeholder="Medpens" autoComplete="off" />
                </Field>
                <Field label="How many">
                    <TextInput type="number" min={1} max={QUANTITY_MAX} value={qty} onChange={(e) => setQty(e.target.value)} />
                </Field>
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
                <Field label="Kind">
                    <Select value={category} onChange={(e) => setCategory(e.target.value)}>
                        {KIND_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                    </Select>
                </Field>
                <Field label="Notes"><TextInput value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={NOTES_MAX} autoComplete="off" /></Field>
            </div>
            <div className="flex items-center gap-2">
                <ActionButton type="submit" size="sm" loading={busy}>Add</ActionButton>
                <ActionButton variant="ghost" size="sm" onClick={onClose} disabled={busy}>Cancel</ActionButton>
            </div>
        </form>
    );
}
