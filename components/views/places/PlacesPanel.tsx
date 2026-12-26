import React, { useEffect, useId, useMemo, useState } from 'react';
import { ActionButton, Banner, MonoLabel, StatusChip } from '../../shared/ui';
import { cx } from '../../shared/ui/surface/cx';
import { useData } from '../../../contexts/DataContext';
import { useAuth } from '../../../contexts/AuthContext';
import { useNotification } from '../../../contexts/NotificationContext';
import { activePlaces, useQuartermaster } from '../../../contexts/QuartermasterContext';
import { useWatchSubset } from '../../../contexts/useWatchSubset';
import type { OrgPlace } from '../../../types';
import PlaceFormModal from './PlaceFormModal';
import {
    PLACE_MODULE_LABEL, PLACE_TYPE_LABEL, TOAST_FAILURE, TOAST_SUCCESS,
    errorMessage, isStoreModuleOff, moduleUsageParts, otherPlaceModule,
    type PlaceAccent, type PlaceModule,
} from './placeHelpers';

interface Props {
    /**
     * Where this list sits: a store module (which counts lead, and which way out a busy row offers), or Logistics'
     * Places page, which names everything at a place as one.
     */
    module: PlaceModule | 'logistics';
    /** Kept for the old store screens that still pass one: v16 places wear the org accent. */
    accent?: PlaceAccent;
    /** Open this module's stock (or armoury) filtered to the place. Offered only on a row this module holds. */
    onShowUsage?: (place: OrgPlace) => void;
    /** Logistics' Places page: a row is picked (its rail shows it), and the add flow sits above, so no New place here. */
    onPick?: (place: OrgPlace) => void;
    selectedId?: number | null;
    /** Drawn under the picked row, across its width (the narrow Places page opens the rail there). */
    pickedSlot?: React.ReactNode;
    hideCreate?: boolean;
}

const pathText = (p: OrgPlace): string | null => p.platformPath ?? null;

/**
 * The org's places, one list. Mounted on Logistics › Places (with the add flow and the picked place's rail) and,
 * until their screens are rebuilt, in Quartermaster › Settings and Warehouse › Places. Places are org-level: the
 * list comes from the `places` subset (org:places:view, no module gate) and every write is an `org:places:*` action.
 *
 * Delete is gone. A place is ARCHIVED: it leaves every picker and its history stays. A place still holding anything
 * shows what, and offers no Archive; the server refuses the race with a message that lands as the toast description.
 * What the OTHER store module holds is named as such, with the way out when that module is switched off.
 *
 * The counts come from the list's own read (`withUsage`): an org-wide scan the server runs only for
 * org:places:manage and only when asked, so no other surface pays for it. A row whose counts have not landed offers
 * no Archive. Every control is on org:places:manage and is hidden, never disabled, without it.
 */
export default function PlacesPanel({ module, onShowUsage, onPick, selectedId = null, pickedSlot, hideCreate = false }: Props) {
    const { rpcAction, orgMeta } = useData();
    const { hasPermission } = useAuth();
    const { addToast, confirm } = useNotification();
    const { places, placesStatus, placesArchivedCount, refreshPlaces } = useQuartermaster();
    const canView = hasPermission('org:places:view');
    const canManage = hasPermission('org:places:manage');
    const headingId = useId();
    const archivedListId = useId();

    const [working, setWorking] = useState<number | null>(null);
    const [form, setForm] = useState<{ place: OrgPlace | null } | null>(null);
    const [showArchived, setShowArchived] = useState(false);
    // 'done' once the list's own read has settled: a row still without counts after that means the counts failed to
    // load, not that they are on their way.
    const [usageRead, setUsageRead] = useState<'pending' | 'done'>('pending');
    useWatchSubset('places', canView);

    useEffect(() => {
        if (!canView) return;
        let live = true;
        const settled = () => { if (live) setUsageRead('done'); };
        void Promise.resolve(refreshPlaces({ includeArchived: canManage, withUsage: canManage })).then(settled, settled);
        return () => { live = false; };
    }, [canView, canManage, refreshPlaces]);

    const active = useMemo(() => activePlaces(places), [places]);
    const archived = useMemo(() => places.filter(p => !!p.archivedAt), [places]);
    const hadPlaces = archived.length > 0 || placesArchivedCount > 0;
    const usageMissing = canManage && usageRead === 'done' && placesStatus === 'ready'
        && active.some(p => p.usage === undefined);

    const isLogistics = module === 'logistics';
    const otherModule = isLogistics ? null : otherPlaceModule(module);
    const otherLabel = otherModule ? PLACE_MODULE_LABEL[otherModule] : '';
    const otherOff = otherModule ? isStoreModuleOff(orgMeta?.features, otherModule) : false;
    const otherOffHint = hasPermission('admin:config:features')
        ? `Turn ${otherLabel} on to clear it.`
        : `Ask an admin to turn ${otherLabel} on.`;

    const reload = () => refreshPlaces({ includeArchived: canManage, withUsage: canManage });

    const archive = async (place: OrgPlace) => {
        const ok = await confirm({ title: `Archive ${place.name}?`, message: 'You can restore it later.', confirmText: 'Archive', variant: 'warning' });
        if (!ok) return;
        setWorking(place.id);
        try {
            await rpcAction('org:places:archive', { placeId: place.id });
            addToast(`Archived ${place.name}`, <i className="fa-solid fa-box-archive" />, TOAST_SUCCESS);
        } catch (err: unknown) {
            addToast(`Can't archive ${place.name}`, <i className="fa-solid fa-xmark" />, TOAST_FAILURE, { description: errorMessage(err) });
        } finally {
            setWorking(null);
            // Either way: a refusal means the row's usage has moved since this page read it.
            await reload();
        }
    };

    const restore = async (place: OrgPlace) => {
        setWorking(place.id);
        try {
            await rpcAction('org:places:restore', { placeId: place.id });
            addToast(`Restored ${place.name}`, <i className="fa-solid fa-check" />, TOAST_SUCCESS);
        } catch (err: unknown) {
            addToast(`Can't restore ${place.name}`, <i className="fa-solid fa-xmark" />, TOAST_FAILURE, { description: errorMessage(err) });
        } finally {
            setWorking(null);
            await reload();
        }
    };

    const showLabel = module === 'warehouse' ? 'Show stock' : 'Show items';
    const usageParts = (place: OrgPlace): { own: string[]; elsewhere: string[] } => {
        if (isLogistics) return { own: [...moduleUsageParts(place.usage, 'warehouse'), ...moduleUsageParts(place.usage, 'quartermaster')], elsewhere: [] };
        return { own: moduleUsageParts(place.usage, module), elsewhere: otherModule ? moduleUsageParts(place.usage, otherModule) : [] };
    };

    if (!canView) return null;

    return (
        <section aria-labelledby={headingId} className="flex flex-col gap-3 min-w-0">
            <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-baseline gap-3 min-w-0">
                    <MonoLabel as="h2" size="xs" tone="accent" weight="semibold" id={headingId} className="tracking-[0.16em]">
                        {isLogistics ? 'Your places' : 'Places'}
                    </MonoLabel>
                    {placesStatus === 'ready' && <MonoLabel size="xs" tone="faint" className="tabular-nums">{active.length}</MonoLabel>}
                </div>
                {canManage && !hideCreate && (
                    <ActionButton variant="primary" size="sm" icon={<i className="fa-solid fa-plus" />} onClick={() => setForm({ place: null })}>New place</ActionButton>
                )}
            </div>

            {placesStatus === 'idle' && (
                <div aria-busy="true" aria-label="Loading places" className="rounded-[13px] border border-line bg-panel px-4 py-4 flex flex-col gap-3">
                    {[60, 45, 52].map((w) => <span key={w} aria-hidden="true" className="block h-3 rounded bg-well animate-pulse" style={{ width: `${w}%` }} />)}
                </div>
            )}

            {placesStatus === 'error' && (
                <Banner tone="risk" variant="boxed"
                    title={<>Places didn&apos;t load.</>}
                    action={<ActionButton variant="ghost" size="sm" onClick={() => { void reload(); }}>Try again</ActionButton>} />
            )}

            {placesStatus === 'ready' && active.length === 0 && (
                <div className="rounded-[13px] border border-line bg-panel px-5 py-6 flex items-center gap-4">
                    <i aria-hidden="true" className="fa-solid fa-map-location-dot text-[20px] text-accent" />
                    <div>
                        <p className="text-[14px] font-semibold text-ink">{hadPlaces ? 'Every place is archived' : 'No places yet'}</p>
                        {canManage && <p className="text-[12.5px] text-mute mt-0.5">{hadPlaces ? 'Restore one or add a new one.' : 'Add one to hold stock.'}</p>}
                    </div>
                </div>
            )}

            {usageMissing && (
                <Banner tone="warn" variant="boxed"
                    title={<>Couldn&apos;t check what each place holds.</>}
                    action={<ActionButton variant="ghost" size="sm" onClick={() => { void reload(); }}>Try again</ActionButton>} />
            )}

            {placesStatus === 'ready' && active.length > 0 && (
                <ul className="rounded-[13px] border border-line bg-panel divide-y divide-line-2 overflow-hidden" aria-label="Places">
                    {active.map(place => {
                        const { own, elsewhere } = usageParts(place);
                        const inUse = own.length > 0 || elsewhere.length > 0;
                        const offerArchive = canManage && place.usage !== undefined && !inUse;
                        const offerShow = own.length > 0 && !!onShowUsage;
                        const busy = working === place.id;
                        const path = pathText(place);
                        const picked = onPick && selectedId === place.id;
                        return (
                            <li
                                key={place.id}
                                data-testid={`place-${place.id}`}
                                className={cx('relative flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3 min-w-0 transition-colors', picked ? 'bg-accent-soft' : onPick && 'hover:bg-well/60')}
                            >
                                {picked && <span aria-hidden="true" className="absolute inset-y-0 left-0 w-0.5 bg-accent" />}
                                <div className="min-w-0 flex-1 basis-56">
                                    {path && (
                                        <div className="font-mono text-[10.5px] tracking-[0.02em] text-dim truncate" title={path} data-testid="place-path">{path}</div>
                                    )}
                                    <h3 className="text-[13.5px] font-semibold text-ink truncate" title={place.name}>
                                        {onPick ? (
                                            <button
                                                type="button"
                                                onClick={() => onPick(place)}
                                                aria-pressed={!!picked}
                                                className="text-left hover:text-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent rounded-sm after:absolute after:inset-0 after:content-['']"
                                            >
                                                {place.name}
                                            </button>
                                        ) : place.name}
                                    </h3>
                                    {place.description && <p className="text-[11.5px] text-dim line-clamp-1">{place.description}</p>}
                                    {inUse && (
                                        <div className="mt-1 space-y-0.5 text-[11.5px] text-ink-2" data-testid="place-usage">
                                            {own.length > 0 && <p><span className="text-dim font-semibold">In use:</span> {own.join(' · ')}</p>}
                                            {elsewhere.length > 0 && <p><span className="text-dim font-semibold">In use in {otherLabel}:</span> {elsewhere.join(' · ')}</p>}
                                            {elsewhere.length > 0 && otherOff && <p className="text-dim">{otherOffHint}</p>}
                                        </div>
                                    )}
                                </div>
                                <MonoLabel size="xs" tone="dim" className="shrink-0">{PLACE_TYPE_LABEL[place.type] ?? place.type}</MonoLabel>
                                {(offerShow || canManage) && (
                                    <div className="relative z-10 flex items-center gap-1 shrink-0">
                                        {offerShow && onShowUsage && (
                                            <ActionButton variant="link" size="sm" onClick={() => onShowUsage(place)} aria-label={`${showLabel} at ${place.name}`}>{showLabel}</ActionButton>
                                        )}
                                        {canManage && (
                                            <ActionButton variant="ghost" size="sm" onClick={() => setForm({ place })} disabled={busy} aria-label={`Edit ${place.name}`}>Edit</ActionButton>
                                        )}
                                        {offerArchive && (
                                            <ActionButton variant="ghost" size="sm" onClick={() => { void archive(place); }} loading={busy} aria-label={`Archive ${place.name}`}>Archive</ActionButton>
                                        )}
                                    </div>
                                )}
                                {picked && pickedSlot != null && <div className="relative z-10 basis-full min-w-0">{pickedSlot}</div>}
                            </li>
                        );
                    })}
                </ul>
            )}

            {canManage && archived.length > 0 && (
                <div className="rounded-[13px] border border-line bg-panel overflow-hidden">
                    <button
                        type="button"
                        onClick={() => setShowArchived(v => !v)}
                        aria-expanded={showArchived}
                        aria-controls={archivedListId}
                        className="w-full flex items-center justify-between gap-3 px-4 py-3 font-mono text-[11px] uppercase tracking-[0.14em] text-dim hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-accent"
                    >
                        <span>Archived ({archived.length})</span>
                        <i className={`fa-solid fa-chevron-${showArchived ? 'up' : 'down'} text-[10px]`} aria-hidden />
                    </button>
                    {showArchived && (
                        <ul id={archivedListId} className="divide-y divide-line-2 border-t border-line-2" aria-label="Archived places">
                            {archived.map(place => (
                                <li key={place.id} data-testid={`archived-place-${place.id}`} className="flex items-center justify-between gap-3 px-4 py-2.5 min-w-0">
                                    <div className="min-w-0">
                                        {place.platformPath && <div className="font-mono text-[10.5px] tracking-[0.02em] text-faint truncate" title={place.platformPath}>{place.platformPath}</div>}
                                        <div className="flex items-center gap-2 min-w-0">
                                            <span className="text-[13px] text-mute truncate" title={place.name}>{place.name}</span>
                                            <StatusChip word="Archived" size="sm" />
                                        </div>
                                    </div>
                                    <ActionButton variant="link" size="sm" onClick={() => { void restore(place); }} loading={working === place.id} aria-label={`Restore ${place.name}`}>Restore</ActionButton>
                                </li>
                            ))}
                        </ul>
                    )}
                </div>
            )}

            {form && (
                <PlaceFormModal
                    place={form.place}
                    places={places}
                    onClose={() => setForm(null)}
                    onSaved={() => { void reload(); }}
                />
            )}
        </section>
    );
}
