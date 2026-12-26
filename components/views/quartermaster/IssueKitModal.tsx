import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { useAuth, useFormatDate } from '../../../contexts/AuthContext';
import { useData } from '../../../contexts/DataContext';
import { useDebouncedValue } from '../../../hooks/useDebouncedValue';
import type { OpKitMember, QmInventoryItem, QmUserRef, User } from '../../../types';
import { useNotification } from '../../../contexts/NotificationContext';
import { isClientTier } from '../../../lib/clientTier';
import { moduleOn } from '../../../lib/modules';
import { fetchIssuableOperations, fetchOpKit } from '../logistics/logisticsReads';
import { grouped } from '../logistics/logisticsModel';
import { useRead } from '../logistics/useRead';
import { ActionButton, Field, MemberChip, Modal, MonoLabel, Select, SkeletonRows, TextInput, refusalWords } from '../../shared/ui';
import { SKELETON_DELAY_MS } from '../../shared/ui/surface/useShownAfter';
import { cx } from '../../shared/ui/surface/cx';
import { answerLost, endPress, heldPress, holdPress } from './issuePress';
import { freeToIssue } from './qmModel';
import { refusalBody } from '../admin/console/people/refusal';
import { toChipData } from '../../../lib/memberChip';
import { useDiscardQuestion } from '../../shared/useDiscardQuestion';
import { useMembers } from '../../../contexts/MembersContext';
import MemberPickEmpty from '../../shared/MemberPickEmpty';
import { rosterUnread } from '../../shared/rosterUnread';

type MemberLike = Pick<User, 'id' | 'name' | 'avatarUrl'> & { rsiHandle?: string | null };

interface Props {
    members: User[];
    /** If provided, kit starts with this item pre-added. */
    seedItem?: QmInventoryItem;
    /** If provided, kit starts targeted at this member. */
    seedMember?: QmUserRef;
    /** If true, member can't be changed (used when opened from a member's Q-Record). */
    lockMember?: boolean;
    onClose: () => void;
    onSubmitted: () => void;
    /** Some of several members were issued before a refusal, or an answer was lost; the page reads again, the dialog stays. */
    onIssuedSome?: () => void;
}

interface Line {
    inventoryId: number;
    quantity: string;
}

/** op_kit pages a roster at most this many times (its own read caps a roster at 2,000, 200 a page). */
const OP_KIT_PAGES_MAX = 10;

/** A press key for one member's issue (qm:issue_bulk's pressKey: 8 to 64 letters, digits and hyphens). */
function newPressKey(): string {
    const uuid = globalThis.crypto?.randomUUID?.();
    return uuid ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}

/**
 * Who on the operation's roster has nothing on issue for it, every page of `op_kit` (qm:manage; it lists the unequipped first, so the read
 * stops once they are all in). Tagged with its operation, so a later choice never adds an earlier one's names.
 */
async function readUnequipped(operationId: string): Promise<{ operationId: string; members: OpKitMember[] }> {
    const members: OpKitMember[] = [];
    let from = 0;
    for (let n = 0; n < OP_KIT_PAGES_MAX; n++) {
        const page = await fetchOpKit(operationId, from);
        members.push(...page.rows.filter((r) => !r.onIssue));
        if (page.next === null || members.length >= page.unequipped || page.rows.some((r) => r.onIssue)) break;
        from = page.next;
    }
    return { operationId, members };
}

export default function IssueKitModal({
    members, seedItem, seedMember, lockMember, onClose, onSubmitted, onIssuedSome,
}: Props) {
    const { rpcAction, orgMeta } = useData();
    const { hasPermission, currentUser } = useAuth();
    const fmt = useFormatDate();
    const { addToast } = useNotification();

    // An issue may name the operation it is for, so the order's "Still unequipped" falls. Read only while this dialog is open, for a viewer who can
    // open operations with the module on; hidden for anyone else. A failed read says so, and the kit can still go with no operation.
    const features = orgMeta?.features as Record<string, { enabled?: boolean } | undefined> | undefined;
    const asksOperations = hasPermission('operations:view') && moduleOn(features, 'operations') && !isClientTier(currentUser, orgMeta);
    const operations = useRead(() => fetchIssuableOperations(currentUser?.organizationId), asksOperations);
    const [operationId, setOperationId] = useState('');

    // Several members ticked into a list, issued one qm:issue_bulk each, in this order.
    const [picked, setPicked] = useState<MemberLike[]>(() => (seedMember ? [seedMember] : []));
    const [memberSearch, setMemberSearch] = useState('');
    const pickedIds = useMemo(() => new Set(picked.map((m) => m.id)), [picked]);
    // Nobody joins the list while a run is going: the run issues to the list as it stood at the press.
    const pick = (u: MemberLike) => { if (submitting) return; setPicked((ms) => (ms.some((m) => m.id === u.id) ? ms : [...ms, u])); setMemberSearch(''); };
    // Each press below takes away the control pressed, so focus goes on to the search (or the next chip's Take off), never to the page.
    const searchRef = useRef<HTMLInputElement>(null);
    const takeOffRef = useRef(new Map<number, HTMLButtonElement>());
    const pickAll = (ms: MemberLike[]) => { ms.forEach(pick); searchRef.current?.focus(); };
    const unpick = (id: number) => {
        const next = picked[picked.findIndex((m) => m.id === id) + 1];
        ((next && takeOffRef.current.get(next.id)) || searchRef.current)?.focus();
        setPicked((ms) => ms.filter((m) => m.id !== id));
    };
    // With an operation named, its roster's unequipped (op_kit, qm:manage like this dialog) can join the list in one press.
    const offersUnequipped = !lockMember && asksOperations && hasPermission('qm:manage') && operationId !== '';
    const unequipped = useRead(() => readUnequipped(operationId), offersUnequipped, operationId);
    // Who this dialog has issued kit to for an operation: never offered again, even before op_kit's read after a stopped run lands.
    const [issuedHere, setIssuedHere] = useState<ReadonlyMap<string, ReadonlySet<number>>>(() => new Map());
    const toAdd = unequipped.state.status === 'ok' && unequipped.state.data.operationId === operationId
        ? unequipped.state.data.members.filter((m) => !pickedIds.has(m.id) && !issuedHere.get(operationId)?.has(m.id)) : null;
    const [lines, setLines] = useState<Line[]>(
        seedItem ? [{ inventoryId: seedItem.id, quantity: '1' }] : [],
    );
    const [pickerSearch, setPickerSearch] = useState('');
    const [pickerOpen, setPickerOpen] = useState(!seedItem);
    const [dueBackAt, setDueBackAt] = useState('');
    const [notes, setNotes] = useState('');
    const [submitting, setSubmitting] = useState(false);
    const [refusal, setRefusal] = useState<string | null>(null);
    /** The line a refused kit stopped on (the server names it), marked until a quantity changes, a line goes, or the next press. */
    const [stoppedOn, setStoppedOn] = useState<number | null>(null);
    const confirmDiscard = useDiscardQuestion();
    const debouncedPickerSearch = useDebouncedValue(pickerSearch.trim(), 250);
    const itemsHeadId = useId();

    // Cache of inventory item details we've seen (seed + picker selections + search results).
    // Used so kit lines can render name/category/quantity without holding the
    // entire org inventory array.
    const [knownInventory, setKnownInventory] = useState<Map<number, QmInventoryItem>>(() => {
        const m = new Map<number, QmInventoryItem>();
        if (seedItem) m.set(seedItem.id, seedItem);
        return m;
    });

    const rememberInventory = useCallback((items: QmInventoryItem[]) => {
        if (!items.length) return;
        setKnownInventory((prev) => {
            const next = new Map(prev);
            for (const it of items) next.set(it.id, it);
            return next;
        });
    }, []);

    const inventoryById = knownInventory;

    // Server-side picker search — fetches inventory matching the query, capped
    // at 40 rows. Avoids holding the entire org inventory in memory.
    const [pickerResults, setPickerResults] = useState<QmInventoryItem[]>([]);
    const [pickerLoading, setPickerLoading] = useState(false);
    // A failed stock read is said with Try again, never drawn as "No inventory matches".
    const [pickerFailed, setPickerFailed] = useState(false);
    const [pickerRetry, setPickerRetry] = useState(0);
    const pickerSeqRef = useRef(0);

    useEffect(() => {
        if (!pickerOpen) return;
        const seq = ++pickerSeqRef.current;
        Promise.resolve()
            .then(() => {
                if (seq !== pickerSeqRef.current) return undefined;
                setPickerLoading(true);
                return rpcAction('qm:list_inventory', {
                    search: debouncedPickerSearch || undefined,
                    includeArchived: false,
                    limit: 40,
                });
            })
            .then((rows: QmInventoryItem[] | undefined) => {
                if (seq !== pickerSeqRef.current) return;
                const list = Array.isArray(rows) ? rows : [];
                setPickerFailed(false);
                setPickerResults(list);
                rememberInventory(list);
            })
            .catch(() => {
                if (seq !== pickerSeqRef.current) return;
                setPickerResults([]);
                setPickerFailed(true);
            })
            .finally(() => {
                if (seq === pickerSeqRef.current) setPickerLoading(false);
            });
    }, [pickerOpen, debouncedPickerSearch, rpcAction, rememberInventory, pickerRetry]);

    const availableForPicker = useMemo(() => {
        const existingIds = new Set(lines.map(l => l.inventoryId));
        return pickerResults.filter(it => !it.isArchived && freeToIssue(it) > 0 && !existingIds.has(it.id));
    }, [pickerResults, lines]);

    const { rosterState } = useMembers();
    const noRoster = rosterUnread(rosterState, members.length);
    const filteredMembers = useMemo(() => {
        const q = memberSearch.trim().toLowerCase();
        const sorted = [...members].sort((a, b) => a.name.localeCompare(b.name));
        const open = sorted.filter((u) => !pickedIds.has(u.id));
        if (!q) return open.slice(0, 40);
        return open.filter(u =>
            u.name.toLowerCase().includes(q) || (u.rsiHandle || '').toLowerCase().includes(q),
        ).slice(0, 40);
    }, [members, memberSearch, pickedIds]);

    const addLine = (item: QmInventoryItem) => {
        setLines(prev => [...prev, { inventoryId: item.id, quantity: '1' }]);
        setPickerSearch('');
        setPickerOpen(false);
    };

    const updateQty = (idx: number, qty: string) => {
        setStoppedOn(null);
        setLines(prev => prev.map((l, i) => i === idx ? { ...l, quantity: qty } : l));
    };

    const removeLine = (idx: number) => {
        setStoppedOn(null);
        setLines(prev => prev.filter((_, i) => i !== idx));
    };

    // Each line goes to every member on the list: what is free on the shelf must cover the line's quantity that many times.
    const each = Math.max(1, picked.length);
    const linesValid = lines.length > 0 && lines.every(l => {
        const qty = Math.trunc(Number(l.quantity));
        const inv = inventoryById.get(l.inventoryId);
        return Number.isFinite(qty) && qty > 0 && !!inv && qty * each <= freeToIssue(inv);
    });
    const valid = picked.length > 0 && linesValid;
    const totalItems = lines.reduce((sum, l) => sum + (Math.trunc(Number(l.quantity)) || 0), 0);

    const submit = async () => {
        if (!valid || submitting || picked.length === 0) return;
        setSubmitting(true);
        setRefusal(null);
        setStoppedOn(null);

        const dueBackIso = dueBackAt ? new Date(dueBackAt).toISOString() : undefined;
        const notesClean = notes.trim() || undefined;
        const payload = lines.map(l => ({
            inventoryId: l.inventoryId,
            quantity: Math.trunc(Number(l.quantity)),
        }));

        // One qm:issue_bulk per member, in the list's order; the first refusal stops the run and says how far it got. Who has their
        // kit leaves the list (and the shelf's figures here fall by what went), so a second press cannot issue to them twice.
        const targets = picked;
        let sent = 0;
        let issued = 0;
        for (const m of targets) {
            // One press, one issue: a key held from a press whose answer was lost (in this dialog or an earlier one, issuePress.ts)
            // is sent again whatever the kit, so the same kit gets the first answer and a changed one PRESS_REUSED when the first went.
            const kept = heldPress(m.id);
            const pressKey = kept?.key ?? newPressKey();
            if (!kept) holdPress(m.id, { key: pressKey, lines: payload, operationId, at: Date.now() });
            try {
                const res = await rpcAction('qm:issue_bulk', {
                    issuedToUserId: m.id,
                    lines: payload,
                    dueBackAt: dueBackIso,
                    notes: notesClean,
                    ...(operationId ? { operationId } : {}),
                    pressKey,
                });
                endPress(m.id);
                sent += 1;
                issued += Array.isArray(res?.issuanceIds) ? res.issuanceIds.length : payload.length;
            } catch (err: unknown) {
                // No answer came back (no reply of the server's was read): the kit may have gone. The key stays, so pressing again,
                // here or in the dialog opened again, finishes it without issuing twice.
                const lost = answerLost(err);
                // The kit was changed after a lost answer, and the kit that press sent had gone: they hold it, so they leave the list.
                const earlier = kept && (err as { code?: unknown }).code === 'PRESS_REUSED' ? kept : null;
                if (!lost) endPress(m.id);
                const stopped = refusalBody(err)?.inventoryId;
                if (typeof stopped === 'number') setStoppedOn(stopped);
                const why = lost
                    ? `No answer came back for ${m.name}. Press Issue again to finish; nothing is issued twice.`
                    : earlier
                        ? `${m.name} already has the kit as it was before the change, from the earlier press. Nothing more was issued to them.`
                        : `Nothing was issued to ${m.name}. ${refusalWords(err, 'Their kit was rolled back.')}`;
                // Who now holds kit from this dialog: this run's issues, then the member whose earlier press went.
                const holders: Array<{ id: number; lines: typeof payload; operationId: string }> = targets.slice(0, sent).map((t) => ({ id: t.id, lines: payload, operationId }));
                if (earlier) holders.push({ id: m.id, lines: earlier.lines, operationId: earlier.operationId });
                if (holders.length > 0) {
                    setPicked((ms) => ms.slice(holders.length));
                    if (holders.some((x) => x.operationId)) {
                        setIssuedHere((prev) => {
                            const next = new Map(prev);
                            for (const x of holders) if (x.operationId) next.set(x.operationId, new Set([...(next.get(x.operationId) ?? []), x.id]));
                            return next;
                        });
                        unequipped.reload();
                    }
                    setKnownInventory((prev) => {
                        const next = new Map(prev);
                        for (const x of holders) {
                            for (const l of x.lines) {
                                const inv = next.get(l.inventoryId);
                                if (inv) next.set(l.inventoryId, { ...inv, quantityOnHand: Math.max(0, inv.quantityOnHand - l.quantity) });
                            }
                        }
                        return next;
                    });
                }
                // The page reads again when kit went, or may have gone (a lost answer), so its shelf figures never stay as they were.
                if (holders.length > 0 || lost) onIssuedSome?.();
                if (sent === 0) {
                    setRefusal(lost
                        ? (targets.length > 1 ? why : 'No answer came back. Press Issue again to finish; nothing is issued twice.')
                        : targets.length > 1
                            ? `None of ${grouped(targets.length)} issued. ${why}`
                            : earlier ? why : `Nothing was issued. ${refusalWords(err, 'The whole kit was rolled back.')}`);
                } else {
                    setRefusal(`${grouped(sent)} of ${grouped(targets.length)} issued. ${why}`);
                }
                setSubmitting(false);
                return;
            }
        }
        addToast(
            targets.length === 1
                ? `Issued ${issued} ${issued === 1 ? 'item' : 'items'} to ${targets[0].name}`
                : `Issued kit to ${grouped(targets.length)} members`,
            <i className="fa-solid fa-check" />,
            'bg-ok/10 text-ok border-ok/50',
        );
        onSubmitted();
    };

    const kitWords =
        lines.length === 0 ? 'Nothing in the kit yet.' :
        lines.length === 1 ? `1 item · ${totalItems}× ${picked.length > 1 ? 'each' : 'total'}` :
        `${lines.length} items · ${totalItems}× ${picked.length > 1 ? 'each' : 'total'}`;
    const titleSubtitle = picked.length > 1 ? `${kitWords} · ${grouped(picked.length)} members` : kitWords;

    // Esc, the backdrop and the X ask before dropping what was typed.
    const dirty = notes.trim() !== '' || dueBackAt !== '' || lines.length > (seedItem ? 1 : 0) || picked.length > 1;
    const lone = picked.length === 1 ? picked[0] : null;

    return (
        <Modal
            open
            onClose={onClose}
            busy={submitting}
            dirty={dirty}
            confirmDiscard={confirmDiscard}
            refusal={refusal}
            size="wide"
            eyebrow={lockMember && lone ? lone.name : 'Quartermaster'}
            title="Issue kit"
            consequence={titleSubtitle}
            footer={(
                <>
                    <ActionButton variant="ghost" onClick={onClose} disabled={submitting}>Cancel</ActionButton>
                    <ActionButton onClick={() => { void submit(); }} loading={submitting} disabled={!valid || submitting}>
                        {picked.length > 1 ? `Issue to ${grouped(picked.length)} members` : lines.length > 1 ? `Issue ${lines.length} items` : 'Issue'}
                    </ActionButton>
                </>
            )}
        >
            <div className="flex flex-col gap-4">
                {lockMember && lone ? (
                    <div className="flex items-center gap-3 rounded-lg border border-line bg-well px-3 py-2">
                        <MemberChip
                            userId={lone.id}
                            person={{ id: lone.id, name: lone.name, avatarUrl: lone.avatarUrl, callsign: lone.rsiHandle ?? null }}
                            density="row"
                            link="none"
                            className="min-w-0 flex-1"
                        />
                    </div>
                ) : (
                    <Field label={picked.length > 1 ? `Issue to · ${grouped(picked.length)}` : 'Issue to'} control={false}>
                        <div className="flex flex-col gap-1.5">
                            {picked.length > 0 && (
                                <ul className="flex flex-wrap gap-1.5" aria-label="Issuing to" data-testid="issue-kit-picked">
                                    {picked.map((m) => (
                                        <li key={m.id} className="flex min-w-0 max-w-full items-center gap-1 rounded-full border border-line bg-well py-0.5 pl-2.5 pr-0.5">
                                            <MemberChip userId={m.id} person={{ id: m.id, name: m.name, avatarUrl: m.avatarUrl, callsign: m.rsiHandle ?? null }} density="inline" link="none" className="min-w-0" />
                                            <button
                                                ref={(el) => { if (el) takeOffRef.current.set(m.id, el); else takeOffRef.current.delete(m.id); }}
                                                type="button"
                                                onClick={() => unpick(m.id)}
                                                disabled={submitting}
                                                className="flex size-8 shrink-0 items-center justify-center rounded-full text-dim hover:bg-ghost hover:text-risk max-md:size-11"
                                                aria-label={`Take ${m.name} off the list`}
                                            >
                                                <i className="fa-solid fa-xmark" aria-hidden="true" />
                                            </button>
                                        </li>
                                    ))}
                                </ul>
                            )}
                            <TextInput
                                ref={searchRef}
                                value={memberSearch}
                                onChange={(e) => setMemberSearch(e.target.value)}
                                placeholder={picked.length > 0 ? 'Add another member' : 'Search members'}
                                aria-label="Search members"
                                disabled={submitting}
                            />
                            <ul className="max-h-44 overflow-y-auto overscroll-contain rounded-lg border border-line" aria-label="Members">
                                {noRoster ? <li className="px-3 py-2"><MemberPickEmpty testId="issue-unread" /></li> : filteredMembers.length === 0 && <li className="px-3 py-2 text-[12.5px] text-mute">No matches.</li>}
                                {filteredMembers.map((u) => (
                                    <li key={u.id} className="border-b border-line-2 last:border-b-0">
                                        <button
                                            type="button"
                                            onClick={() => pickAll([u])}
                                            disabled={submitting}
                                            className="flex min-h-11 w-full items-center px-3 py-1.5 text-left hover:bg-ghost"
                                            aria-label={`Add ${u.name}`}
                                        >
                                            <MemberChip userId={u.id} person={toChipData(u)} density="row" link="none" className="min-w-0" />
                                        </button>
                                    </li>
                                ))}
                            </ul>
                        </div>
                    </Field>
                )}

                {asksOperations && (
                    operations.state.status === 'unavailable' ? (
                        <Field label="For an operation" control={false}>
                            <p role="status" className="flex flex-wrap items-center gap-2 text-[12.5px] text-mute" data-testid="issue-kit-op-unavailable">
                                Couldn't read the operations. The kit can still be issued without one.
                                <ActionButton size="sm" variant="link" onClick={operations.reload}>Try again</ActionButton>
                            </p>
                        </Field>
                    ) : (
                        <Field label="For an operation">
                            <Select
                                value={operationId}
                                onChange={(e) => setOperationId(e.target.value)}
                                disabled={operations.state.status === 'loading'}
                                data-testid="issue-kit-op"
                            >
                                <option value="">{operations.state.status === 'loading' ? 'Loading…' : 'None'}</option>
                                {operations.state.status === 'ok' && operations.state.data.map((o) => (
                                    <option key={o.id} value={o.id}>{o.scheduledStart ? `${o.name} · ${fmt.date(o.scheduledStart)}` : o.name}</option>
                                ))}
                            </Select>
                            {offersUnequipped && <UnequippedOffer state={unequipped.state} toAdd={toAdd} busy={submitting} onRetry={unequipped.reload} onAdd={(ms) => pickAll(ms.map((m) => ({ id: m.id, name: m.name, avatarUrl: m.avatarUrl ?? '' })))} />}
                        </Field>
                    )
                )}

                <section aria-labelledby={itemsHeadId} className="flex flex-col gap-2">
                    <div className="flex items-center justify-between">
                        <MonoLabel as="h3" id={itemsHeadId} size="xs" tone="accent">Items in kit</MonoLabel>
                        {lines.length > 0 && !pickerOpen && (
                            <ActionButton size="sm" variant="link" onClick={() => setPickerOpen(true)}>
                                <i className="fa-solid fa-plus mr-1" aria-hidden="true" />Add item
                            </ActionButton>
                        )}
                    </div>
                    {lines.length > 0 && (
                        <ul className="flex flex-col overflow-hidden rounded-lg border border-line">
                            {lines.map((line, idx) => {
                                const inv = inventoryById.get(line.inventoryId);
                                const qty = Math.trunc(Number(line.quantity));
                                const free = inv ? freeToIssue(inv) : 0;
                                const sold = inv?.quantityHeld ?? 0;
                                const overStock = !!inv && qty * each > free;
                                const stopped = stoppedOn === line.inventoryId;
                                const invalid = overStock || stopped || !Number.isFinite(qty) || qty < 1;
                                return (
                                    <li key={line.inventoryId} className={cx('flex items-center gap-2 border-b border-line-2 px-3 py-2 last:border-b-0', invalid && 'bg-risk/5')}>
                                        <div className="min-w-0 flex-1">
                                            <div className="truncate text-[13px] font-semibold text-ink">{inv?.catalog?.name || inv?.customName || `Item #${line.inventoryId}`}</div>
                                            <div className="truncate font-mono text-[11px] text-mute">
                                                {inv?.catalog?.category || 'custom'}
                                                {inv && ` · ${grouped(inv.quantityOnHand)} on hand`}
                                                {sold > 0 && ` · ${grouped(sold)} held for a buyer`}
                                                {inv && each > 1 && Number.isFinite(qty) && qty > 0 && ` · ${grouped(qty * each)} for ${grouped(each)} members`}
                                                {overStock && <span className="text-risk"> · {free > 0 ? `only ${grouped(free)} can go` : 'none can go'}</span>}
                                                {stopped && !overStock && <span className="text-risk"> · stopped the kit</span>}
                                            </div>
                                        </div>
                                        <TextInput
                                            type="number"
                                            inputMode="numeric"
                                            min={1}
                                            max={Math.floor(free / each) || 1}
                                            value={line.quantity}
                                            onChange={(e) => updateQty(idx, e.target.value)}
                                            className="w-20 py-1.5 text-right font-mono"
                                            aria-label="Quantity"
                                            aria-invalid={invalid || undefined}
                                        />
                                        <button
                                            type="button"
                                            onClick={() => removeLine(idx)}
                                            className="flex size-9 shrink-0 items-center justify-center rounded-lg text-dim hover:bg-ghost hover:text-risk"
                                            aria-label="Remove line"
                                        >
                                            <i className="fa-solid fa-xmark" aria-hidden="true" />
                                        </button>
                                    </li>
                                );
                            })}
                        </ul>
                    )}

                    {pickerOpen && (
                        <div className="flex flex-col gap-1.5 rounded-lg border border-line bg-well p-2">
                            <TextInput
                                value={pickerSearch}
                                onChange={(e) => setPickerSearch(e.target.value)}
                                placeholder={lines.length === 0 ? 'Search items to add' : 'Add another item'}
                                aria-label="Search the stock"
                            />
                            <ul className="max-h-44 overflow-y-auto overscroll-contain" aria-label="Stock">
                                {pickerLoading && availableForPicker.length === 0 && (
                                    <li><SkeletonRows rows={3} bar="h-10 rounded-md" label="Searching the stock" delay={SKELETON_DELAY_MS} className="px-2 py-2" /></li>
                                )}
                                {!pickerLoading && pickerFailed && (
                                    <li className="flex items-center gap-2 px-2 py-2 text-[12.5px] text-warn" data-testid="kit-stock-unread">
                                        <span className="flex-1 min-w-0">Couldn&apos;t read the stock.</span>
                                        <ActionButton variant="link" size="sm" onClick={() => setPickerRetry((n) => n + 1)}>Try again</ActionButton>
                                    </li>
                                )}
                                {!pickerLoading && !pickerFailed && availableForPicker.length === 0 && (
                                    <li className="px-2 py-2 text-[12.5px] text-mute">
                                        {pickerSearch
                                            ? 'No matches.'
                                            : lines.length > 0
                                                ? 'No more items available.'
                                                : 'No inventory matches. Type to search.'}
                                    </li>
                                )}
                                {availableForPicker.map((it) => (
                                    <li key={it.id}>
                                        <button
                                            type="button"
                                            onClick={() => addLine(it)}
                                            className="flex min-h-10 w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-[13px] text-ink-2 hover:bg-ghost"
                                        >
                                            <span className="flex-1 truncate">{it.catalog?.name || it.customName}</span>
                                            {it.catalog?.category && <span className="font-mono text-[10px] uppercase text-mute">{it.catalog.category}</span>}
                                            <span className="font-mono text-[11px] text-mute">{grouped(freeToIssue(it))} left</span>
                                        </button>
                                    </li>
                                ))}
                            </ul>
                            {lines.length > 0 && (
                                <ActionButton size="sm" variant="ghost" onClick={() => { setPickerOpen(false); setPickerSearch(''); }}>
                                    Close picker
                                </ActionButton>
                            )}
                        </div>
                    )}
                </section>

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <Field label="Due back" hint="Applies to every line">
                        <TextInput
                            type="datetime-local"
                            value={dueBackAt}
                            onChange={(e) => setDueBackAt(e.target.value)}
                        />
                    </Field>
                    <Field label="Notes">
                        <TextInput
                            value={notes}
                            onChange={(e) => setNotes(e.target.value)}
                            maxLength={400}
                            placeholder="Op Nightstorm"
                        />
                    </Field>
                </div>
            </div>
        </Modal>
    );
}

/**
 * "Add the N still unequipped" under the operation, from its roster (op_kit). A read that failed says so with Try again, never
 * "everyone is equipped"; with nobody left to add, nothing is offered.
 */
function UnequippedOffer({ state, toAdd, busy, onRetry, onAdd }: {
    state: { status: 'loading' | 'ok' | 'unavailable' };
    toAdd: OpKitMember[] | null;
    /** A run is going: nobody is added to the list it issues to. */
    busy: boolean;
    onRetry: () => void;
    onAdd: (members: OpKitMember[]) => void;
}) {
    if (state.status === 'unavailable') {
        return (
            <p role="status" className="mt-1.5 flex flex-wrap items-center gap-2 text-[12.5px] text-mute" data-testid="issue-kit-unequipped-unread">
                Couldn&apos;t read who is still unequipped.
                <ActionButton size="sm" variant="link" onClick={onRetry}>Try again</ActionButton>
            </p>
        );
    }
    if (toAdd === null || toAdd.length === 0) return null;
    return (
        <ActionButton size="sm" variant="link" className="mt-1 w-fit max-md:min-h-11" onClick={() => onAdd(toAdd)} disabled={busy} data-testid="issue-kit-add-unequipped">
            <i className="fa-solid fa-user-plus mr-1" aria-hidden="true" />{`Add the ${grouped(toAdd.length)} still unequipped`}
        </ActionButton>
    );
}
