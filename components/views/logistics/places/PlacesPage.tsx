import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ActionButton, MonoLabel, PlaceLabel } from '../../../shared/ui';
import Field, { Select, TextArea, TextInput } from '../../../shared/ui/surface/Field';
import { cx } from '../../../shared/ui/surface/cx';
import { useAuth } from '../../../../contexts/AuthContext';
import { useData } from '../../../../contexts/DataContext';
import { useNotification } from '../../../../contexts/NotificationContext';
import { activePlaces, useQuartermaster } from '../../../../contexts/QuartermasterContext';
import { withViewTransition } from '../../../../lib/motion';
import { useNavActions } from '../../../../contexts/useNavActions';
import { canOpenView } from '../../../../lib/viewGates';
import { useViewGateContext } from '../../../../hooks/useJumpTo';
import type { OrgPlace, PlatformLocation, QmLocationType } from '../../../../types';
import PlacesPanel from '../../places/PlacesPanel';
import PlaceFormModal from '../../places/PlaceFormModal';
import HullPicker, { PlaceHullFact } from '../../places/HullPicker';
import { useHullPickerOpen } from '../../places/useHullPickerOpen';
import { moduleOn } from '../../../../lib/modules';
import {
    DESCRIPTION_MAX, NAME_MAX, PLACE_TYPE_LABEL, TOAST_FAILURE, TOAST_SUCCESS, errorMessage,
} from '../../places/placeHelpers';
import { LogisticsBody } from '../LogisticsFrame';
import LogisticsHeader from '../LogisticsHeader';
import CatalogueSearch from './CatalogueSearch';
import { grouped } from '../logisticsModel';

const TYPE_ORDER: QmLocationType[] = ['hangar', 'station', 'ship', 'custom'];

/** The width the rail sits beside the list from (lg): below it the rail opens under the picked row. */
const WIDE_QUERY = '(min-width: 64rem)';

/** Is the page wide enough for the rail beside the list? A browser that cannot answer is treated as wide. */
function useWide(): boolean {
    const query = useMemo(() => (typeof window !== 'undefined' && typeof window.matchMedia === 'function' ? window.matchMedia(WIDE_QUERY) : null), []);
    const [wide, setWide] = useState(() => query?.matches ?? true);
    useEffect(() => {
        if (!query) return;
        const on = () => setWide(query.matches);
        query.addEventListener('change', on);
        return () => query.removeEventListener('change', on);
    }, [query]);
    return wide;
}

/** What the add flow has picked: a catalogue place, or a name typed with no pin. */
type Pick = { kind: 'catalogue'; loc: PlatformLocation } | { kind: 'typed'; name: string };

/**
 * 1d — Places: one list, one door, pinned to the catalogue. A manager adds a place by finding it in the game
 * catalogue and then naming their own part of it; the list below is every place the org keeps; the rail is the place
 * picked from it (its catalogue path, its kind, what sits there, and the pin). org:places:view reads it, even while
 * Logistics is off; every write is org:places:manage, hidden without it.
 */
export default function PlacesPage() {
    const { hasPermission } = useAuth();
    const { places, placesStatus, placesArchivedCount } = useQuartermaster();
    const canManage = hasPermission('org:places:manage');
    const [pickedId, setPickedId] = useState<number | null>(null);
    const active = useMemo(() => activePlaces(places), [places]);
    const picked = active.find((p) => p.id === pickedId) ?? null;
    const pinned = active.filter((p) => p.platformLocationId != null).length;
    const wide = useWide();
    const rail = <PlaceRail place={picked} places={places} counts={{ active: active.length, pinned, archived: placesArchivedCount }} ready={placesStatus === 'ready'} inline={!wide} />;
    const summary = placesStatus === 'ready' ? `${grouped(active.length)} ${active.length === 1 ? 'place' : 'places'} · ${grouped(pinned)} pinned` : undefined;

    return (
        <>
            <LogisticsHeader view="logistics-places" meta={summary} />
            <LogisticsBody>
            <div className="lg-split">
                <div className="flex flex-col gap-5 min-w-0">
                    {canManage && <AddPlace places={places} onAdded={(id) => setPickedId(id)} />}
                    <PlacesPanel
                        module="logistics"
                        hideCreate
                        onPick={(p) => withViewTransition(() => setPickedId(p.id === pickedId ? null : p.id))}
                        selectedId={pickedId}
                        pickedSlot={!wide && picked ? rail : undefined}
                    />
                </div>
                {wide && rail}
            </div>
            </LogisticsBody>
        </>
    );
}

// ── Add a place ──────────────────────────────────────────────────────────────────────────────────────────────────

function AddPlace({ places, onAdded }: { places: readonly OrgPlace[]; onAdded: (id: number | null) => void }) {
    const { rpcAction } = useData();
    const { addToast } = useNotification();
    const { refreshPlaces } = useQuartermaster();
    const [pick, setPick] = useState<Pick | null>(null);
    const [label, setLabel] = useState('');
    const [type, setType] = useState<QmLocationType>('hangar');
    const [parentId, setParentId] = useState<number | null>(null);
    const [note, setNote] = useState('');
    const [hullId, setHullId] = useState<number | null>(null);
    const hullPicker = useHullPickerOpen();
    const [saving, setSaving] = useState(false);
    const labelRef = useRef<HTMLInputElement>(null);
    const parents = useMemo(() => activePlaces(places), [places]);

    const choose = (next: Pick, from?: HTMLElement) => {
        if (from) from.style.viewTransitionName = 'lg-pick';
        withViewTransition(() => {
            setPick(next);
            setLabel(next.kind === 'catalogue' ? next.loc.name : next.name);
        });
        setTimeout(() => labelRef.current?.focus(), 0);
    };
    const reset = () => withViewTransition(() => { setPick(null); setLabel(''); setParentId(null); setNote(''); setType('hangar'); setHullId(null); });

    const trimmed = label.trim();
    const valid = trimmed.length > 0 && trimmed.length <= NAME_MAX;
    const add = async (e: React.FormEvent) => {
        e.preventDefault();
        if (!pick || !valid || saving) return;
        setSaving(true);
        try {
            const created = await rpcAction('org:places:create', {
                name: trimmed,
                type,
                ...(pick.kind === 'catalogue' ? { platformLocationId: pick.loc.id } : {}),
                ...(parentId != null ? { parentId } : {}),
                ...(note.trim() ? { description: note.trim() } : {}),
                ...(type === 'ship' && hullId != null ? { userShipId: hullId } : {}),
            }) as { id?: unknown } | null;
            addToast(`Added ${trimmed}`, <i className="fa-solid fa-check" />, TOAST_SUCCESS);
            await refreshPlaces({ includeArchived: true, withUsage: true });
            onAdded(typeof created?.id === 'number' ? created.id : null);
            reset();
        } catch (err: unknown) {
            addToast("Couldn't add the place", <i className="fa-solid fa-xmark" />, TOAST_FAILURE, { description: errorMessage(err) });
        } finally {
            setSaving(false);
        }
    };

    return (
        <section aria-label="Add a place" className="lg-panel rounded-[13px] border border-line bg-panel overflow-hidden">
            <div className="px-5 pt-4 pb-5 flex flex-col gap-3">
                <MonoLabel as="h2" size="xs" tone="accent" weight="semibold" className="tracking-[0.16em]">Add a place</MonoLabel>
                {!pick && (
                    <CatalogueSearch
                        label="Search the game catalogue"
                        onPick={(loc, from) => choose({ kind: 'catalogue', loc }, from)}
                        onTypedName={(name) => choose({ kind: 'typed', name })}
                    />
                )}
                {pick && (
                    <div className="lg-pick flex items-center gap-3 rounded-[11px] border border-accent-line bg-accent-soft px-4 py-3">
                        <i aria-hidden="true" className={`fa-solid ${pick.kind === 'catalogue' ? 'fa-location-dot' : 'fa-pen'} text-accent text-[13px]`} />
                        <span className="min-w-0 flex-1">
                            {pick.kind === 'catalogue'
                                ? <PlaceLabel name={pick.loc.name} path={pick.loc.path} />
                                : <span className="block text-[13.5px] font-semibold text-ink">{pick.name}<span className="font-normal text-dim"> · not in the catalogue</span></span>}
                        </span>
                        <ActionButton variant="link" size="sm" onClick={reset}>Change</ActionButton>
                    </div>
                )}
            </div>
            {pick && (
                <form onSubmit={add} aria-label="Name your part of it" className="lg-rise border-t border-line-2 px-5 py-5 flex flex-col gap-4">
                    <MonoLabel as="h3" size="xs" tone="accent" weight="semibold" className="tracking-[0.16em]">Then name your own part of it</MonoLabel>
                    <div className="grid gap-3 @min-[36rem]:grid-cols-2">
                        <Field label="Your label">
                            <TextInput ref={labelRef} value={label} onChange={(e) => setLabel(e.target.value)} maxLength={NAME_MAX} placeholder="Main Hangar" />
                        </Field>
                        <Field label="Kind">
                            <Select value={type} onChange={(e) => setType(e.target.value as QmLocationType)}>
                                {TYPE_ORDER.map((t) => <option key={t} value={t}>{PLACE_TYPE_LABEL[t]}</option>)}
                            </Select>
                        </Field>
                    </div>
                    {hullPicker && type === 'ship' && <HullPicker value={hullId} onChange={setHullId} />}
                    <details className="group">
                        <summary className="cursor-pointer list-none font-mono text-[11px] uppercase tracking-[0.14em] text-dim hover:text-ink inline-flex items-center gap-2">
                            <i aria-hidden="true" className="fa-solid fa-chevron-right text-[9px] transition-transform group-open:rotate-90" /> Inside another place, or a note
                        </summary>
                        <div className="mt-3 grid gap-3 @min-[36rem]:grid-cols-2">
                            <Field label="Inside">
                                <Select value={parentId ?? ''} onChange={(e) => setParentId(e.target.value ? Number(e.target.value) : null)}>
                                    <option value="">Nowhere else</option>
                                    {parents.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                                </Select>
                            </Field>
                            <Field label="Note">
                                <TextArea value={note} onChange={(e) => setNote(e.target.value)} rows={1} maxLength={DESCRIPTION_MAX} className="resize-none" />
                            </Field>
                        </div>
                    </details>
                    <div className="flex flex-wrap items-center gap-2">
                        <ActionButton type="submit" variant="primary" size="sm" disabled={!valid || saving} loading={saving}>Add place</ActionButton>
                        <ActionButton variant="ghost" size="sm" onClick={reset} disabled={saving}>Cancel</ActionButton>
                    </div>
                </form>
            )}
        </section>
    );
}

// ── The picked place ─────────────────────────────────────────────────────────────────────────────────────────────

function PlaceRail({ place, places, counts, ready, inline }: {
    place: OrgPlace | null;
    places: readonly OrgPlace[];
    counts: { active: number; pinned: number; archived: number };
    ready: boolean;
    /** Opened under the picked row (narrow): no resting state, and it sits inside the row. */
    inline: boolean;
}) {
    const { hasPermission } = useAuth();
    const { rpcAction, orgMeta } = useData();
    const { addToast } = useNotification();
    const { refreshPlaces } = useQuartermaster();
    const fleetOn = moduleOn(orgMeta?.features as Record<string, { enabled?: boolean } | undefined> | undefined, 'fleet');
    const canManage = hasPermission('org:places:manage');
    // The armoury opens on this place (?view=quartermaster&place=<id>) for a viewer who can open it.
    const { openQuartermaster } = useNavActions();
    const armouryOpen = canOpenView('quartermaster', useViewGateContext());
    const [pinning, setPinning] = useState(false);
    const [saving, setSaving] = useState(false);
    const [editing, setEditing] = useState(false);
    const reload = () => refreshPlaces({ includeArchived: canManage, withUsage: canManage });

    const pin = async (platformLocationId: number | null) => {
        if (!place) return;
        setSaving(true);
        try {
            await rpcAction('org:places:update', { placeId: place.id, platformLocationId });
            addToast(platformLocationId === null ? `Unpinned ${place.name}` : `Pinned ${place.name}`, <i className="fa-solid fa-check" />, TOAST_SUCCESS);
            setPinning(false);
            await reload();
        } catch (err: unknown) {
            addToast("Couldn't change the pin", <i className="fa-solid fa-xmark" />, TOAST_FAILURE, { description: errorMessage(err) });
        } finally {
            setSaving(false);
        }
    };

    if (!place) {
        // At rest the rail is the org's places in figures; with no place yet there is nothing to sum, so no rail.
        if (inline || (ready && counts.active === 0)) return null;
        return (
            <aside aria-label="Your places" className="lg-panel rounded-[13px] border border-line bg-panel px-5 py-5" style={{ '--i': 1 } as React.CSSProperties}>
                {ready ? (
                    <dl className="grid grid-cols-3 gap-3">
                        {[['Places', counts.active], ['Pinned', counts.pinned], ['Archived', counts.archived]].map(([k, v]) => (
                            <div key={k as string} className="flex flex-col gap-1">
                                <dt><MonoLabel size="xs" tone="dim">{k}</MonoLabel></dt>
                                <dd className="text-[26px] font-bold leading-none tabular-nums text-ink">{grouped(v as number)}</dd>
                            </div>
                        ))}
                    </dl>
                ) : <span aria-hidden="true" className="block h-8 rounded bg-well animate-pulse" />}
            </aside>
        );
    }

    const parent = place.parentId != null ? places.find((p) => p.id === place.parentId) ?? null : null;
    const isPinned = place.platformLocationId != null;
    return (
        <aside aria-label={place.name} className={cx('lg-rail lg-rise rounded-[13px] border border-accent-line bg-panel overflow-hidden', inline ? 'mt-2' : 'lg-panel')} style={{ '--i': 1 } as React.CSSProperties}>
            <div className="px-5 py-5 bg-linear-150 from-accent-soft to-transparent to-70% flex flex-col gap-2">
                <PlaceLabel name={place.name} path={place.platformPath} truncate={false} className="[&>span:last-child]:text-[18px]" />
                {isPinned
                    ? <MonoLabel size="xs" tone="ok" className="inline-flex items-center gap-1.5"><i aria-hidden="true" className="fa-solid fa-thumbtack" /> Pinned to the catalogue</MonoLabel>
                    : <MonoLabel size="xs" tone="dim">Not pinned</MonoLabel>}
            </div>
            <dl className="px-5 py-4 grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-2.5 text-[13px] border-t border-line-2">
                <dt className="text-dim">Kind</dt><dd className="text-ink">{PLACE_TYPE_LABEL[place.type] ?? place.type}</dd>
                {parent && (<><dt className="text-dim">Inside</dt><dd className="text-ink truncate">{parent.name}</dd></>)}
                <PlaceHullFact place={place} fleetOn={fleetOn} />
                {place.description && (<><dt className="text-dim">Note</dt><dd className="text-ink-2">{place.description}</dd></>)}
            </dl>
            {armouryOpen && (
                <div className="px-5 pb-4 -mt-1">
                    <ActionButton variant="link" size="sm" icon={<i className="fa-solid fa-boxes-stacked" />} onClick={() => openQuartermaster('quartermaster', { place: place.id })}>Open in the armoury</ActionButton>
                </div>
            )}
            {canManage && (
                <div className="px-5 py-4 border-t border-line-2 flex flex-col gap-3">
                    {pinning ? (
                        <>
                            <CatalogueSearch label="Pin to a catalogue place" autoFocus onPick={(loc) => { void pin(loc.id); }} />
                            <div><ActionButton variant="ghost" size="sm" onClick={() => setPinning(false)} disabled={saving}>Keep it as it is</ActionButton></div>
                        </>
                    ) : (
                        <div className="flex flex-wrap items-center gap-2">
                            <ActionButton variant="ghost" size="sm" icon={<i className="fa-solid fa-thumbtack" />} onClick={() => setPinning(true)}>
                                {isPinned ? 'Change pin' : 'Pin to the catalogue'}
                            </ActionButton>
                            {isPinned && <ActionButton variant="ghost" size="sm" onClick={() => { void pin(null); }} loading={saving}>Unpin</ActionButton>}
                            <ActionButton variant="ghost" size="sm" icon={<i className="fa-solid fa-pen" />} onClick={() => setEditing(true)}>Edit</ActionButton>
                        </div>
                    )}
                </div>
            )}
            {editing && <PlaceFormModal place={place} places={places} onClose={() => setEditing(false)} onSaved={() => { void reload(); }} />}
        </aside>
    );
}
