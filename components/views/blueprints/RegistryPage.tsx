import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ActionButton, Chip, FilterBar, Pager, Popover, usePagedRows, usePageSize } from '../../shared/ui';
import { cx } from '../../shared/ui/surface/cx';
import { useData } from '../../../contexts/DataContext';
import { useNotification } from '../../../contexts/NotificationContext';
import { useNavigation } from '../../../contexts/NavigationContext';
import { REALTIME_RECONNECTED_EVENT } from '../../../contexts/DataCoreContext';
import { useDebouncedValue } from '../../../hooks/useDebouncedValue';
import { withViewTransition } from '../../../lib/motion';
import type { Blueprint } from '../../../types';
import { LogisticsBody, TOOL_BUTTON } from '../logistics/LogisticsFrame';
import { PageUnavailable, PanelLoading } from '../logistics/HubPanel';
import { useRead, useWindowSignals } from '../logistics/useRead';
import { BLUEPRINT_SIGNAL, ownerLine, type BlueprintCan } from './blueprintsModel';
import BlueprintEditor from './BlueprintEditor';
import BillOfMaterialsDialog from './BillOfMaterialsDialog';
import type { BlueprintsChrome } from './BlueprintsView';

const LIST_CAP = 500;
type Show = 'all' | 'offered' | 'mine';

/**
 * The Registry: who holds which blueprint (members only, never a Client: it names owners). An owner offers or stops
 * offering to craft (consent never passes to a moderator), the row's one act; Edit and Remove sit in the row menu, the
 * Stock page's pattern (the owner, or blueprint:manage, with blueprint:register; the server gates each again).
 */
export default function RegistryPage({ can, meId, chrome }: { can: BlueprintCan; meId: number | null; chrome: BlueprintsChrome }) {
    const { rpcAction } = useData();
    const { addToast, confirm } = useNotification();
    const [search, setSearch] = useState('');
    const q = useDebouncedValue(search.trim(), 250);
    // The blueprint the address names (a search's row, `?view=blueprints-registry&blueprint=<id>`): the Registry's own read for
    // that one id, under a Blueprint facet that clears back to the whole Registry; an id the read does not answer (another
    // org's, removed) opens the Registry as it is and corrects the address.
    const nav = useNavigation();
    const named = typeof nav.storeItem === 'string' && /^[1-9]\d{0,9}$/.test(nav.storeItem) ? Number(nav.storeItem) : null;
    const read = useRead<{ named: number | null; rows: Blueprint[] }>(async () => {
        const rows = await rpcAction('blueprint:list_registry', named !== null
            ? { strict: true, blueprintId: named, limit: 1 }
            : { strict: true, search: q || undefined, limit: LIST_CAP });
        if (!Array.isArray(rows)) throw new Error('registry');
        return { named, rows: rows as Blueprint[] };
    }, true, `${named ?? ''}:${q}:${chrome.rev}`);
    useWindowSignals(read.reload, [BLUEPRINT_SIGNAL, REALTIME_RECONNECTED_EVENT]);
    const namedMissing = named !== null && read.state.status === 'ok' && read.state.data.named === named && read.state.data.rows.length === 0;
    useEffect(() => { if (namedMissing) nav.replaceStoreItem('blueprints-registry', null); }, [namedMissing, nav]);
    const clearNamed = () => withViewTransition(() => nav.openStoreItem('blueprints-registry', null));
    // Lane 7: the blueprint open in its row for editing, never a dialog with Save.
    const [editing, setEditing] = useState<number | null>(null);
    // The bill of materials, for the blueprint's owner or blueprint:manage (set_materials' own gate).
    const [billOf, setBillOf] = useState<Blueprint | null>(null);
    const [busy, setBusy] = useState<number | null>(null);
    const [show, setShow] = useState<Show>('all');
    // An answer for another target (the last one, on screen while the next read runs) is never drawn under this one.
    const rows = useMemo(() => (read.state.status === 'ok' && read.state.data.named === named ? read.state.data.rows : []), [read.state, named]);
    const settled = read.state.status !== 'ok' || read.state.data.named === named;
    const namedBlueprint = named !== null ? rows.find((b) => b.id === named) ?? null : null;
    const offering = rows.filter((b) => b.offersCrafting).length;
    const mineCount = rows.filter((b) => b.ownerId === meId).length;
    const shown = rows.filter((b) => (show === 'offered' ? b.offersCrafting : show === 'mine' ? b.ownerId === meId : true));
    const cut = named === null && rows.length >= LIST_CAP;
    const [per, setPer] = usePageSize('blueprints.registry');
    const paged = usePagedRows(shown, per, `${show}|${q}`);
    const listRef = useRef<HTMLHeadingElement>(null);

    const act = async (bp: Blueprint, run: () => Promise<unknown>, fail: string) => {
        setBusy(bp.id);
        try {
            await run();
            read.reload();
        } catch (err) {
            addToast(fail, null, '', { variant: 'error', description: err instanceof Error ? err.message : undefined });
        } finally {
            setBusy(null);
        }
    };
    const remove = async (bp: Blueprint) => {
        const ok = await confirm({ title: `Remove ${bp.itemName}?`, message: 'Requests already raised for it stay.', confirmText: 'Remove', variant: 'warning' });
        if (ok) await act(bp, () => rpcAction('blueprint:delete', { blueprintId: bp.id }), "Couldn't remove the blueprint");
    };

    return (
        <>
            {chrome.header(read.state.status === 'ok' && named === null ? `${rows.length.toLocaleString('en-GB')}${cut ? '+' : ''} registered` : undefined)}
            <LogisticsBody tabs={chrome.tabs}>
                {(read.state.status === 'loading' || !settled) && <div className="rounded-[13px] border border-line bg-panel"><PanelLoading rows={5} label="Loading the registry" /></div>}
                {read.state.status === 'unavailable' && <PageUnavailable what="the registry" onRetry={read.reload} />}
                {read.state.status === 'ok' && settled && (
                    <>
                        <FilterBar
                            label="Filter the registry"
                            search={{ value: search, onChange: (v) => { if (named !== null) clearNamed(); setSearch(v); }, placeholder: 'Search blueprints', label: 'Search the registry' }}
                            facets={namedBlueprint ? [{
                                key: 'blueprint', name: 'Blueprint', icon: 'fa-scroll', anyLabel: 'Every blueprint', value: namedBlueprint.id,
                                options: [{ value: namedBlueprint.id, label: namedBlueprint.itemName }],
                                onChange: (v: string | number | null) => { if (v === null) clearNamed(); },
                            }] : undefined}
                            quick={{
                                label: 'Show', value: show, defaultValue: 'all', onChange: (k) => withViewTransition(() => setShow(k as Show)),
                                options: [
                                    { key: 'all', label: 'Everything', count: rows.length },
                                    { key: 'offered', label: 'Offered', count: offering },
                                    ...(mineCount > 0 ? [{ key: 'mine', label: 'Yours', count: mineCount }] : []),
                                ],
                            }}
                            count={paged.pages > 1 || shown.length !== rows.length ? { shown: shown.length, total: rows.length, noun: 'blueprints', nounOne: 'blueprint' } : undefined}
                            onClearAll={() => withViewTransition(() => { setSearch(''); setShow('all'); if (named !== null) nav.openStoreItem('blueprints-registry', null); })}
                        />
                        {shown.length === 0 ? (
                            <p className="lg-panel rounded-[13px] border border-line bg-panel px-5 py-5 text-[13.5px] text-mute">{q || show !== 'all' ? 'Nothing matches.' : 'No blueprints registered yet.'}</p>
                        ) : (
                            <div className="flex min-w-0 flex-col">
                            <section aria-label="Registered blueprints" className="lg-panel rounded-[13px] border border-line bg-panel overflow-hidden">
                                <h2 ref={listRef} tabIndex={-1} className="sr-only">Registered blueprints</h2>
                                <ul className="divide-y divide-line-2">
                                    {paged.rows.map((bp, i) => {
                                        const mine = bp.ownerId === meId;
                                        const manages = (mine || can.manage) && can.register;
                                        return (
                                            <li key={bp.id} className="lg-rise flex flex-wrap items-center gap-x-3 gap-y-2 px-5 py-3.5 transition-colors hover:bg-well/40 @min-[40rem]:grid @min-[40rem]:grid-cols-[minmax(0,1fr)_9.5rem_2.75rem] @min-[40rem]:gap-x-4" style={{ '--i': Math.min(i, 12) } as React.CSSProperties} data-testid={`blueprint-${bp.id}`}>
                                                <div className="min-w-0 flex-1 basis-56">
                                                    <div className="flex flex-wrap items-center gap-2">
                                                        <h3 className="text-[13.5px] font-semibold text-ink">{bp.itemName}</h3>
                                                        {bp.offersCrafting && <Chip tone="accent" size="sm">Offered</Chip>}
                                                        {bp.category && <Chip tone="neutral" size="sm">{bp.category}</Chip>}
                                                    </div>
                                                    <p className="text-[12px] text-dim">{mine ? 'Yours' : ownerLine(bp.owner?.name, bp.owner?.rsiHandle)}</p>
                                                    {bp.notes && <p className="mt-1 text-[12.5px] text-ink-2">{bp.notes}</p>}
                                                </div>
                                                <div className="flex justify-end @max-[40rem]:empty:hidden">
                                                    {mine && can.register && (
                                                        <ActionButton variant="ghost" size="sm" loading={busy === bp.id} onClick={() => { void act(bp, () => rpcAction('blueprint:update', { blueprintId: bp.id, offersCrafting: !bp.offersCrafting }), "Couldn't change the offer"); }} className={TOOL_BUTTON}>
                                                            {bp.offersCrafting ? 'Stop offering' : 'Offer to craft'}
                                                        </ActionButton>
                                                    )}
                                                </div>
                                                <div className={cx('flex justify-end', !manages && '@max-[40rem]:hidden')}>
                                                    {manages && <RegistryMenu bp={bp} onEdit={() => withViewTransition(() => setEditing(bp.id))} onBill={() => setBillOf(bp)} onRemove={() => { void remove(bp); }} />}
                                                </div>
                                                {editing === bp.id && manages && (
                                                    <div className="basis-full @min-[40rem]:col-span-full">
                                                        <BlueprintEditor blueprint={bp} onChanged={read.reload} onClose={() => withViewTransition(() => setEditing(null))} />
                                                    </div>
                                                )}
                                            </li>
                                        );
                                    })}
                                </ul>
                                {cut && <p className="border-t border-line-2 px-5 py-3 text-[12px] text-warn">The first {LIST_CAP.toLocaleString('en-GB')} are shown.</p>}
                            </section>
                            <Pager className="mt-3" page={paged.page} pages={paged.pages} total={paged.total} noun="blueprints" nounOne="blueprint" focusRef={listRef} label="Registry pages"
                                size={per} onSize={setPer} onPage={(n) => withViewTransition(() => paged.setPage(n))} />
                            </div>
                        )}
                    </>
                )}
            </LogisticsBody>
            {billOf && <BillOfMaterialsDialog blueprint={billOf} onClose={() => setBillOf(null)} />}
        </>
    );
}

const ITEM = 'w-full flex items-center gap-2.5 rounded-md px-2.5 min-h-9 max-md:min-h-11 text-left text-[12.5px] text-ink-2 hover:bg-ghost hover:text-ink outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-accent-line';

function RegistryMenu({ bp, onEdit, onBill, onRemove }: { bp: Blueprint; onEdit: () => void; onBill: () => void; onRemove: () => void }) {
    const [open, setOpen] = useState(false);
    const go = (fn: () => void) => () => { setOpen(false); fn(); };
    return (
        <Popover
            role="menu"
            label={`${bp.itemName} actions`}
            placement="bottom-end"
            open={open}
            onOpenChange={setOpen}
            trigger={(p) => (
                <button type="button" {...p} aria-label={`More for ${bp.itemName}`} className="inline-flex size-[34px] max-md:size-11 items-center justify-center rounded-lg border border-line bg-ghost text-mute transition-colors duration-150 hover:border-line-strong hover:text-ink active:scale-95 outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-line">
                    <i className="fa-solid fa-ellipsis text-[12px]" aria-hidden="true" />
                </button>
            )}
        >
            <button type="button" role="menuitem" className={ITEM} onClick={go(onEdit)}><i aria-hidden="true" className="fa-solid fa-pen w-3.5 text-[11px] text-dim" />Edit</button>
            <button type="button" role="menuitem" className={ITEM} onClick={go(onBill)}><i aria-hidden="true" className="fa-solid fa-list-check w-3.5 text-[11px] text-dim" />Bill of materials</button>
            <button type="button" role="menuitem" className={cx(ITEM, 'text-risk hover:text-risk')} onClick={go(onRemove)}><i aria-hidden="true" className="fa-solid fa-trash w-3.5 text-[11px]" />Remove</button>
        </Popover>
    );
}
