import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { useCommsNets } from '../../../contexts/DataContext';
import { useMembers } from '../../../contexts/MembersContext';
import { useConfig } from '../../../contexts/ConfigContext';
import { useAuth } from '../../../contexts/AuthContext';
import { useNotification } from '../../../contexts/NotificationContext';
import { ActionButton, Banner, Chip, Modal, MonoLabel, Provenance, RowTable, type Column } from '../../shared/ui';
import { Skeleton } from '../../shared/ui/surface/Skeleton';
import { CARRIER_WORDS } from '../../../lib/commsNets';
import { consolePage } from '../../../lib/adminConsole/pages';
import { listProvenance } from '../../../lib/listMeta';
import type { CommsNet, CommsNetKey, CreateCommsNetPayload } from '../../../types';
import { CreateNetModal, EditNetModal } from './CommsNetForm';
import {
    NET_IN_USE, SUBTITLE_SEPARATOR, blockerLines, deleteBlockersOf, inUseBlockersOf, isBlocked, isUnusable,
    neighbourKey, netSubtitleParts, refusalOf, reorderKeys, standingNets, unitNets, unitNetsIntro, unusableNets, unusableWords,
    type WayOut,
} from './commsNetsModel';

/**
 * The one place a net is named, ordered, made and deleted.
 *
 *   - Standing nets: name, carrier by its product name, purpose, 1c's subtitle; the start net
 *     marked; reordered by up / down buttons AND drag, one code path; made with a name and a
 *     carrier (the slug is the server's); deleted with the refusal stated on the page with its
 *     way out.
 *   - Unit nets: the unit's real name, and "shown as SQD-… on the radio" under it while the
 *     dock and the console still show that guess. Switched on and off in the unit editor, not
 *     here; the way there is stated for who is reading (admin:config:units).
 *   - A legacy channel whose id reads as a unit or request room is listed LAST, flagged by the
 *     server as unusable: it says why and offers Delete, and nothing else.
 *   - Operation nets: one line. Never a list or a count (a count over classified ops is the
 *     withheld-count class). Request nets are not listed.
 *
 * Everything here is comms:manage (the view's own gate, and every comms:* action's; radio:manage
 * its alias through the ladder hasPermission reads). Controls a viewer cannot use are rendered
 * out, never disabled.
 */

type Dialog =
    | { kind: 'create' }
    | { kind: 'edit'; key: CommsNetKey }
    | { kind: 'delete'; key: CommsNetKey }
    | null;

type Dir = 'up' | 'down';

const ROW_ICON_BUTTON = 'size-8 inline-flex items-center justify-center rounded-md text-dim hover:text-ink hover:bg-ghost transition-[color,background-color] duration-150 outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-line';

/**
 * The standing net under a drag event: its row's net cell carries `data-net-key`, matched back
 * against the keys on screen (so nothing read off the DOM is trusted as a key).
 */
function rowKeyAt(target: EventTarget | null, keys: readonly CommsNetKey[]): CommsNetKey | null {
    const el = target instanceof Element ? target : null;
    const tagged = el?.closest('[role="row"]')?.querySelector('[data-net-key]');
    const key = tagged?.getAttribute('data-net-key');
    return key ? (keys.find((k) => k === key) ?? null) : null;
}

export default function CommsNetsEditor() {
    const {
        commsNets, commsNetsStatus, commsNetsRefreshFailed, watchCommsNets, refreshCommsNets,
        createCommsNet, updateCommsNet, reorderCommsNets, deleteCommsNet, setCommsNetAccess, setStartNet, readDiscordChannels,
        readNetDiscordRoles,
    } = useCommsNets();
    const { units = [], roles = [] } = useMembers();
    const { radioConfig } = useConfig();
    const { hasPermission } = useAuth();
    const { addToast } = useNotification();
    const canManage = hasPermission('comms:manage');
    // "Who may hear it" reads the Discord role map, which is the Discord page's (admin:config:discord): drawn only for a holder.
    const canReadRoleMap = hasPermission('admin:config:discord');
    // A unit's radio switch and link live on the console's Units page (admin:update_unit): the way out a
    // page states depends on whether this viewer can go there. A Client never reaches this editor, which
    // sits on comms:manage).
    const canEditUnits = consolePage('structure.units').anyOf.some((p) => hasPermission(p));
    const headingId = useId();
    const sectionRef = useRef<HTMLElement>(null);
    const newNetRef = useRef<HTMLElement>(null);

    // Read on mount, and let realtime refresh the list only while this is on screen.
    useEffect(() => {
        if (!canManage) return;
        return watchCommsNets();
    }, [canManage, watchCommsNets]);

    const [dialog, setDialog] = useState<Dialog>(null);

    const nets = useMemo(() => commsNets?.nets ?? [], [commsNets]);
    const byKey = useMemo(() => new Map(nets.map((n) => [n.key, n])), [nets]);

    // -- Order: the list as the server has it, or as the last move left it while that write is out --
    const [pendingOrder, setPendingOrder] = useState<CommsNetKey[] | null>(null);
    const standing = useMemo(() => {
        const list = standingNets(nets);
        if (!pendingOrder) return list;
        const at = new Map(pendingOrder.map((k, i) => [k, i]));
        return [...list].sort((a, b) => (at.get(a.key) ?? Number.MAX_SAFE_INTEGER) - (at.get(b.key) ?? Number.MAX_SAFE_INTEGER));
    }, [nets, pendingOrder]);
    const order = useMemo(() => standing.map((n) => n.key), [standing]);
    // Listed after the working nets, outside the order: they are never reordered, only deleted.
    const unusable = useMemo(() => unusableNets(nets), [nets]);
    const standingRows = useMemo(() => [...standing, ...unusable], [standing, unusable]);
    const unitRows = useMemo(() => unitNets(nets), [nets]);

    // Reorders go out one after another (each carries the whole order, so the last one wins on the
    // server as it does on screen); only the latest clears the pending order.
    const writeChainRef = useRef<Promise<void>>(Promise.resolve());
    const reorderSeqRef = useRef(0);
    const commitOrder = useCallback((next: CommsNetKey[]) => {
        const seq = ++reorderSeqRef.current;
        setPendingOrder(next);
        const run = writeChainRef.current.then(() => reorderCommsNets({ keys: next }));
        writeChainRef.current = run.catch(() => undefined);
        run.catch((e: unknown) => {
            addToast('The new order was not saved', null, '', { variant: 'error', description: refusalOf(e).message });
        }).finally(() => {
            if (seq === reorderSeqRef.current) setPendingOrder(null);
        });
    }, [reorderCommsNets, addToast]);

    // After a button move the focus follows the row: the same button if the row still has it,
    // else its other one (the first row has no "up", the last no "down").
    const buttonsRef = useRef(new Map<string, HTMLButtonElement>());
    const refocusRef = useRef<{ key: CommsNetKey; dir: Dir } | null>(null);
    useEffect(() => {
        const want = refocusRef.current;
        if (!want) return;
        refocusRef.current = null;
        const other: Dir = want.dir === 'up' ? 'down' : 'up';
        (buttonsRef.current.get(`${want.key}|${want.dir}`) ?? buttonsRef.current.get(`${want.key}|${other}`))?.focus();
    }, [order]);

    // After a delete the row that had the focus is gone (the dialog's opener with it), so the focus
    // goes to the row that took its place, else the one above, else "New net" — never <body>. The
    // target is armed BEFORE the write, naming the net that must be gone (`gone`): the nets re-read
    // can land and render while the write's `main` re-read is still out, and the focus must move
    // then, not wait for a render that may never come. A refused delete disarms it.
    const focusAfterDeleteRef = useRef<{ key: CommsNetKey | null; gone: CommsNetKey } | null>(null);
    const focusRowOrNew = useCallback((key: CommsNetKey | null) => {
        const cells = sectionRef.current ? Array.from(sectionRef.current.querySelectorAll('[data-net-key]')) : [];
        const row = key === null ? null : cells.find((el) => el.getAttribute('data-net-key') === key)?.closest('[role="row"]');
        if (row instanceof HTMLElement) row.focus();
        else newNetRef.current?.focus();
    }, []);

    const move = (key: CommsNetKey, dir: Dir) => {
        const at = order.indexOf(key);
        const next = reorderKeys(order, key, dir === 'up' ? at - 1 : at + 1);
        if (!next) return;
        refocusRef.current = { key, dir };
        commitOrder(next);
    };

    // -- Drag: the accelerator for the same move --
    const [dragKey, setDragKey] = useState<CommsNetKey | null>(null);
    const [dropKey, setDropKey] = useState<CommsNetKey | null>(null);
    const endDrag = () => { setDragKey(null); setDropKey(null); };
    const onDragOver = (e: React.DragEvent) => {
        if (!dragKey) return;
        const target = rowKeyAt(e.target, order);
        if (!target || target === dragKey) {
            setDropKey(null);
            return;
        }
        e.preventDefault();
        e.dataTransfer.dropEffect = 'move';
        setDropKey(target);
    };
    const onDrop = (e: React.DragEvent) => {
        if (!dragKey) return;
        e.preventDefault();
        const target = rowKeyAt(e.target, order) ?? dropKey;
        const from = dragKey;
        endDrag();
        if (!target) return;
        const next = reorderKeys(order, from, order.indexOf(target));
        if (next) commitOrder(next);
    };

    // -- Lookups --
    const unitsById = useMemo(() => new Map(units.map((u) => [u.id, u])), [units]);
    // Every standing row, the unusable ones too: a unit linked to one opens it in the dock
    // (RadioWidget finds the link among all the channels), so it "uses" that net.
    const standingNameBySlug = useMemo(() => {
        const m = new Map<string, string>();
        for (const n of standingRows) if (n.channelSlug !== undefined) m.set(n.channelSlug, n.name);
        return m;
    }, [standingRows]);
    /** The standing net a unit's net is linked to (the dock opens that one for its members). */
    const usesFor = (net: CommsNet): string | null => {
        if (net.unitId === undefined) return null;
        const linked = unitsById.get(net.unitId)?.linkedChannelId;
        return linked ? (standingNameBySlug.get(linked) ?? null) : null;
    };

    const hasLiveKitNet = standing.some((n) => n.carrier === 'livekit');
    // An unusable channel can still be the start net (the old form could pick it): that is a start net set.
    const noStartNet = hasLiveKitNet && !standingRows.some((n) => n.isStartNet);
    const provenance = listProvenance(commsNets?.meta, { what: 'nets', remedy: '' });

    // -- Cells --
    /**
     * The net cell: its name, and 1c's second line without the scope word its table already says.
     * `purposeInline`: the table hides its Purpose column below lg, so the purpose joins the second
     * line there (and only there).
     */
    const netCell = (net: CommsNet, purposeInline: boolean) => {
        const broken = isUnusable(net);
        const parts = broken ? [] : netSubtitleParts(net, net.scope === 'unit' ? usesFor(net) : null);
        const purpose = purposeInline && !broken ? net.purpose : null;
        return (
            <div data-net-key={net.key} className="min-w-0 flex flex-col gap-[3px]">
                <span className="flex items-center gap-2 min-w-0">
                    <span className="truncate text-[13px] font-semibold text-ink">{net.name}</span>
                    {net.isStartNet && <Chip size="sm" tone="accent" data-testid="start-net-chip">Start net</Chip>}
                    {broken && <Chip size="sm" tone="warn" data-testid="unusable-chip">Can&apos;t be used</Chip>}
                    {/* The carrier column hides below md; the product name is still on the row. */}
                    <Chip size="sm" className="md:hidden">{CARRIER_WORDS[net.carrier]}</Chip>
                </span>
                {broken ? (
                    <span className="truncate text-[11.5px] text-warn" title={unusableWords(net)} data-testid="net-subtitle">{unusableWords(net)}</span>
                ) : parts.length > 0 || purpose ? (
                    <span className="truncate text-[11.5px] text-mute" data-testid="net-subtitle">
                        {parts.join(SUBTITLE_SEPARATOR)}
                        {purpose ? (
                            <span className="lg:hidden" data-testid="net-subtitle-purpose">
                                {parts.length > 0 ? SUBTITLE_SEPARATOR : ''}{purpose}
                            </span>
                        ) : null}
                    </span>
                ) : null}
            </div>
        );
    };
    const carrierCell = (net: CommsNet) => <Chip size="sm" data-testid="net-carrier-chip">{CARRIER_WORDS[net.carrier]}</Chip>;
    const purposeCell = (net: CommsNet) => (net.purpose
        ? <span className="text-ink-2">{net.purpose}</span>
        : <span className="text-faint" aria-label="No purpose">·</span>);

    const orderCell = (net: CommsNet) => {
        // An unusable net is outside the order: no grip, no arrows (hidden, never disabled).
        if (isUnusable(net)) return null;
        const at = order.indexOf(net.key);
        const slot = (dir: Dir, show: boolean) => (show ? (
            <button
                type="button"
                ref={(el) => {
                    const id = `${net.key}|${dir}`;
                    if (el) buttonsRef.current.set(id, el);
                    else buttonsRef.current.delete(id);
                }}
                onClick={() => move(net.key, dir)}
                aria-label={`Move ${net.name} ${dir}`}
                className={ROW_ICON_BUTTON}
            >
                <i className={`fa-solid ${dir === 'up' ? 'fa-arrow-up' : 'fa-arrow-down'} text-[11px]`} aria-hidden="true" />
            </button>
        ) : <span className="size-8" aria-hidden="true" />);
        return (
            <span className="inline-flex items-center justify-end gap-0.5">
                <span
                    draggable
                    onDragStart={(e) => {
                        setDragKey(net.key);
                        e.dataTransfer.effectAllowed = 'move';
                        e.dataTransfer.setData('text/plain', net.name);
                    }}
                    onDragEnd={endDrag}
                    // A press on the grip starts a drag; it is not a request to open the net.
                    onClick={(e) => e.stopPropagation()}
                    title="Drag to reorder"
                    data-testid="drag-handle"
                    className="size-8 inline-flex items-center justify-center text-faint hover:text-ink cursor-grab active:cursor-grabbing"
                >
                    <i className="fa-solid fa-grip-vertical text-[12px]" aria-hidden="true" />
                    <span className="sr-only">Drag to reorder {net.name}, or use the arrows</span>
                </span>
                {slot('up', at > 0)}
                {slot('down', at >= 0 && at < order.length - 1)}
            </span>
        );
    };

    const standingColumns: Column<CommsNet>[] = [
        { key: 'net', header: 'Net', width: 'minmax(0,2fr)', render: (n) => netCell(n, true) },
        { key: 'carrier', header: 'Carrier', width: '132px', hideBelow: 'md', render: carrierCell },
        { key: 'purpose', header: 'Purpose', width: 'minmax(0,2fr)', hideBelow: 'lg', render: purposeCell },
        { key: 'order', header: 'Order', width: '120px', align: 'end', render: orderCell },
    ];
    const unitColumns: Column<CommsNet>[] = [
        { key: 'net', header: 'Net', width: 'minmax(0,2fr)', render: (n) => netCell(n, false) },
        { key: 'carrier', header: 'Carrier', width: '132px', hideBelow: 'md', render: carrierCell },
        { key: 'purpose', header: 'Purpose', width: 'minmax(0,2fr)', render: purposeCell },
    ];

    // -- Writes --
    // Each field of the dialog saves itself; its Save sends the channel, then each list that changed; each list carries the base it was
    // edited from, and one that changed underneath is refused (409 STALE_LIST) before anything is
    // written to it. The dialog reloads it (CommsNetForm).
    const permissionChoices = commsNets?.permissionChoices ?? [];

    // A net made, deleted or made the start net shows where it was done (its row, the dialog's mark): no success toast. A
    // toast is for what the screen cannot show: a net made whose details were not saved, the lists saved as the dialog closes.
    const create = async (payload: CreateCommsNetPayload) => {
        const { detailsSaved } = await createCommsNet(payload);
        if (!detailsSaved) {
            // The net exists (a retry would make a second one); only its overlay failed.
            addToast(`Created ${payload.name}`, null, '', {
                variant: 'warning',
                description: 'The net was made, but its purpose and in-game details were not saved. Edit the net to add them.',
            });
        }
    };

    const editing = dialog?.kind === 'edit' ? byKey.get(dialog.key) ?? null : null;
    const deleting = dialog?.kind === 'delete' ? byKey.get(dialog.key) ?? null : null;
    // A standing LiveKit net that is not already the start net can be made it (its slug is what
    // settings.radioConfig.channelName holds).
    const startSlug = editing && editing.scope === 'standing' && editing.carrier === 'livekit' && !editing.isStartNet
        ? (editing.channelSlug ?? null)
        : null;
    const deleteBlockers = deleting ? deleteBlockersOf(deleting, units) : null;
    const wayOut: WayOut = {
        canEditUnits,
        otherLiveKitNets: deleting ? standing.filter((n) => n.carrier === 'livekit' && n.key !== deleting.key).length : 0,
    };

    // Once the delete dialog is gone, the target is spent, whatever happened, so no later list change
    // can move the focus. The neighbour takes it (see focusRowOrNew) only if the net is off the list:
    // the dialog also goes when the nets read lands without it while the write is still out, and a net
    // still listed (the write went through, its re-read did not land) keeps the focus the dialog left.
    useEffect(() => {
        const want = focusAfterDeleteRef.current;
        if (!want || deleting) return;
        focusAfterDeleteRef.current = null;
        if (standingRows.some((n) => n.key === want.gone)) return;
        focusRowOrNew(want.key);
    }, [deleting, standingRows, focusRowOrNew]);

    const removeNet = async (net: CommsNet) => {
        focusAfterDeleteRef.current = { key: neighbourKey(standingRows.map((n) => n.key), net.key), gone: net.key };
        try {
            await deleteCommsNet({ key: net.key });
        } catch (e) {
            // Refused (NET_IN_USE, or any failure): the net stays, and nothing may take the focus later.
            focusAfterDeleteRef.current = null;
            throw e;
        }
    };

    // The view is gated on comms:manage; a viewer who lost it mid-session sees nothing to act on.
    if (!canManage) return null;

    return (
        <section ref={sectionRef} aria-labelledby={headingId} className="space-y-6" data-testid="comms-nets-editor">
            <div className="flex flex-wrap items-end justify-between gap-3">
                <div className="min-w-0">
                    <MonoLabel as="h2" id={headingId} size="lg" tone="accent" weight="bold">Nets</MonoLabel>
                    <p className="mt-1.5 text-[12.5px] text-mute">What each net is called, what it&apos;s for, and what carries it.</p>
                </div>
                <ActionButton ref={newNetRef} size="sm" icon={<i className="fa-solid fa-plus text-[11px]" />} onClick={() => setDialog({ kind: 'create' })}>
                    New net
                </ActionButton>
            </div>

            {commsNetsStatus === 'error' && (
                <Banner
                    tone="risk"
                    variant="boxed"
                    title="The nets didn't load."
                    action={<ActionButton variant="link" size="sm" onClick={() => { void refreshCommsNets(); }}>Try again</ActionButton>}
                />
            )}
            {commsNetsStatus === 'ready' && commsNetsRefreshFailed && (
                <Banner
                    tone="warn"
                    variant="boxed"
                    title="Couldn't refresh the nets."
                    action={<ActionButton variant="link" size="sm" onClick={() => { void refreshCommsNets(); }}>Try again</ActionButton>}
                >
                    This list may be out of date.
                </Banner>
            )}

            {commsNets === null && commsNetsStatus !== 'error' && (
                <div role="status" className="space-y-2">
                    <span className="sr-only">Loading the nets…</span>
                    {[0, 1, 2].map((i) => <Skeleton key={i} className="h-14 rounded-[10px]" />)}
                </div>
            )}

            {commsNets !== null && (
                <>
                    <div className="space-y-2.5">
                        <div className="flex flex-wrap items-baseline justify-between gap-2">
                            <MonoLabel as="h3" size="md" tone="accent">Standing</MonoLabel>
                            {noStartNet && (
                                <span className="text-[12px] text-mute" data-testid="no-start-net">
                                    No start net is set. Open a LiveKit net to make it the start net.
                                </span>
                            )}
                        </div>
                        <div onDragOver={onDragOver} onDrop={onDrop} onDragLeave={(e) => { if (e.currentTarget === e.target) setDropKey(null); }}>
                            <RowTable
                                caption="Standing nets"
                                columns={standingColumns}
                                rows={standingRows}
                                rowKey={(n) => n.key}
                                // An unusable net opens straight to its delete: there is nothing to edit.
                                onRowClick={(n) => setDialog({ kind: isUnusable(n) ? 'delete' : 'edit', key: n.key })}
                                rowClassName={(n) => (n.key === dropKey ? 'bg-accent-soft/50' : n.key === dragKey ? 'opacity-50' : undefined)}
                                emptyState="No standing nets yet. Make one with New net."
                                data-testid="standing-nets"
                            />
                        </div>
                        {provenance && <Provenance {...provenance} />}
                    </div>

                    <div className="space-y-2.5">
                        <div>
                            <MonoLabel as="h3" size="md" tone="accent">Unit nets</MonoLabel>
                            <p className="mt-1.5 text-[12px] text-mute" data-testid="unit-nets-intro">{unitNetsIntro(canEditUnits)}</p>
                        </div>
                        <RowTable
                            caption="Unit nets"
                            columns={unitColumns}
                            rows={unitRows}
                            rowKey={(n) => n.key}
                            onRowClick={(n) => setDialog({ kind: 'edit', key: n.key })}
                            emptyState="No unit has its own net."
                            data-testid="unit-nets"
                        />
                    </div>

                    <div className="space-y-1.5" data-testid="operation-nets">
                        <MonoLabel as="h3" size="md" tone="accent">Operation nets</MonoLabel>
                        <p className="text-[12.5px] text-mute">Operation nets are planned inside each operation.</p>
                    </div>
                </>
            )}

            {dialog?.kind === 'create' && (
                <CreateNetModal
                    livekitReady={radioConfig.configured === true}
                    onClose={() => setDialog(null)}
                    onCreate={create}
                />
            )}

            {editing && !isUnusable(editing) && (
                <EditNetModal
                    key={editing.key}
                    net={editing}
                    units={units}
                    roles={roles}
                    permissions={permissionChoices}
                    canEditUnits={canEditUnits}
                    uses={editing.scope === 'unit' ? usesFor(editing) : null}
                    onClose={() => setDialog(null)}
                    readChannels={readDiscordChannels}
                    readDiscordRoles={canReadRoleMap ? () => readNetDiscordRoles(editing.key) : undefined}
                    onSaveDetails={(patch) => updateCommsNet({ key: editing.key, patch })}
                    onSaveList={(list) => setCommsNetAccess({ key: editing.key, mode: list.mode, rules: list.rules, baseRuleKeys: list.baseRuleKeys })}
                    onSaved={(name) => addToast(`Saved ${name}`, null, '', { variant: 'success' })}
                    onRefusedAfterClose={(words) => addToast(`Your change to ${editing.name} was not saved`, null, '', { variant: 'error', description: words })}
                    onMakeStartNet={startSlug !== null
                        ? async () => { await setStartNet(startSlug); }
                        : undefined}
                    // Never a dialog from a dialog: the delete question replaces this one.
                    onDelete={editing.scope === 'standing' ? () => setDialog({ kind: 'delete', key: editing.key }) : undefined}
                />
            )}

            {deleting && (
                <DeleteNetModal
                    key={deleting.key}
                    net={deleting}
                    lines={deleteBlockers ? blockerLines(deleteBlockers, wayOut) : []}
                    blocked={deleteBlockers ? isBlocked(deleteBlockers) : false}
                    wayOut={wayOut}
                    onClose={() => setDialog(null)}
                    onDelete={() => removeNet(deleting)}
                />
            )}
        </section>
    );
}

// ── Delete: the question, or the refusal with its way out ────────────────────────────────────────

interface DeleteNetModalProps {
    net: CommsNet;
    /** What this page already knows blocks it, as the page states it (empty when nothing does). */
    lines: string[];
    blocked: boolean;
    /** Who is reading, for the server's refusal worded from its counts. */
    wayOut: WayOut;
    onClose: () => void;
    onDelete: () => Promise<void>;
}

function DeleteNetModal({ net, lines, blocked, wayOut, onClose, onDelete }: DeleteNetModalProps) {
    // The server's own refusal (409 NET_IN_USE) when this page's copy of the units or the start
    // net was out of date: shown in the same place, worded from its counts with the way out THIS
    // reader can take, or in the server's words when it carried no counts.
    const [refused, setRefused] = useState<string[] | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [busy, setBusy] = useState(false);
    const stopped = blocked || refused !== null;

    const confirm = async () => {
        setBusy(true);
        setError(null);
        try {
            await onDelete();
            onClose();
        } catch (e) {
            const r = refusalOf(e);
            if (r.code === NET_IN_USE) {
                const counted = inUseBlockersOf(e);
                setRefused(counted ? blockerLines(counted, wayOut) : [r.message]);
            } else {
                setError(r.message);
            }
        } finally {
            setBusy(false);
        }
    };

    if (stopped) {
        return (
            <Modal
                open
                onClose={onClose}
                tone="warn"
                size="confirm"
                title={`${net.name} can't be deleted yet`}
                data-testid="delete-net-refused"
                footer={<ActionButton variant="ghost" onClick={onClose}>Close</ActionButton>}
            >
                <ul className="space-y-2 text-[13px] text-ink-2">
                    {(refused ?? lines).map((line) => <li key={line}>{line}</li>)}
                </ul>
            </Modal>
        );
    }

    // An unusable net (its id reads as a unit or request room) says why before it goes; its room
    // is some unit's or request's, so nothing about who is on it changes.
    const broken = isUnusable(net);
    return (
        <Modal
            open
            onClose={onClose}
            tone="danger"
            size="confirm"
            eyebrow="Can't be undone"
            title={`Delete ${net.name}?`}
            consequence={broken
                ? unusableWords(net)
                : net.carrier === 'livekit'
                    ? 'Nobody on it is cut off. New joins are refused once it\'s gone.'
                    : 'Its written details go with it.'}
            data-testid="delete-net"
            footer={(
                <>
                    <ActionButton variant="ghost" onClick={onClose} disabled={busy}>Cancel</ActionButton>
                    <ActionButton variant="danger" onClick={() => { void confirm(); }} loading={busy}>Delete net</ActionButton>
                </>
            )}
        >
            <p>{broken ? 'It comes off the radio\'s list of nets.' : 'Its listen and speak lists go with it.'}</p>
            {error && <p role="alert" className="mt-2 text-[12.5px] text-risk" data-testid="delete-net-error">{error}</p>}
        </Modal>
    );
}
