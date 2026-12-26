import React, { useState } from 'react';
import type { FleetBerthView } from '../../../../types';
import { ActionButton, Field, Modal, Select, Switch, TextInput } from '../../../shared/ui';
import { useDiscardQuestion } from '../../../shared/useDiscardQuestion';
import { HULL_SIZES, SIZE_WORDS, BERTH_CAPACITY_MAX, BERTH_CAPACITY_MIN, BERTH_NAME_MAX, type HullSize } from '../../../../lib/fleet/sizes';
import CatalogueSearch from '../../logistics/places/CatalogueSearch';
import { berthLabel } from '../fleetReads';
import { pathStops } from '../../../shared/ui/surface/logisticsMeasure';
import { overBy, oversize, sizeLimitWords } from './berthModel';

/**
 * The catalogue site it is at (searched, MyRSI's list; or none), its name, the largest size it takes, how many it holds, and whether it is long-term
 * storage. A capacity under what the berth holds now, or a size under the largest hull it holds, is said in warn and saved (it warns, never blocks).
 * Delete says first how many hulls will read Somewhere else; the server refuses when that number moved (409, its words).
 */
export interface BerthFormValue { platformLocationId: number | null; name: string; maxSize: HullSize; capacity: number; storageOnly: boolean }

export default function BerthDialog({ berth, busy, onClose, onSave, onDelete }: {
    /** Null: a new berth. */
    berth: FleetBerthView | null;
    busy: boolean;
    onClose: () => void;
    onSave: (v: BerthFormValue) => void;
    onDelete: (b: FleetBerthView) => void;
}) {
    const discardQuestion = useDiscardQuestion();
    const [site, setSite] = useState<{ id: number; name: string; path: string | null } | null>(
        berth && berth.platformLocationId !== null ? { id: berth.platformLocationId, name: berth.site?.name ?? 'A site', path: berth.site?.path ?? null } : null,
    );
    const [picking, setPicking] = useState(!berth);
    const [name, setName] = useState(berth?.name ?? '');
    const [maxSize, setMaxSize] = useState<HullSize>(berth?.maxSize ?? 'large');
    const [capacity, setCapacity] = useState(String(berth?.capacity ?? 4));
    const [storageOnly, setStorageOnly] = useState(berth?.storageOnly ?? false);
    const cap = Number(capacity);
    const capOk = Number.isInteger(cap) && cap >= BERTH_CAPACITY_MIN && cap <= BERTH_CAPACITY_MAX;
    const over = berth && capOk ? overBy({ occupants: berth.occupants, capacity: cap }) : 0;
    const big = berth ? oversize(berth, maxSize) : null;
    const dirty = !berth ? name.trim() !== '' : name !== berth.name || maxSize !== berth.maxSize || cap !== berth.capacity || storageOnly !== berth.storageOnly || (site?.id ?? null) !== berth.platformLocationId;

    return (
        <Modal open onClose={onClose} title={berth ? `Edit ${berthLabel(berth)}` : 'New berth'} size="standard" dirty={dirty} confirmDiscard={discardQuestion}
            onSubmit={() => { if (name.trim() && capOk) onSave({ platformLocationId: site?.id ?? null, name: name.trim(), maxSize, capacity: cap, storageOnly }); }}
            footer={(
                <>
                    {berth && (
                        <ActionButton type="button" variant="link" className="mr-auto text-risk max-md:min-h-11" onClick={() => onDelete(berth)} data-testid="berth-delete">Delete berth</ActionButton>
                    )}
                    <ActionButton type="button" variant="ghost" onClick={onClose}>Cancel</ActionButton>
                    <ActionButton type="submit" variant="primary" loading={busy} disabled={!name.trim() || !capOk} data-testid="berth-save">{berth ? 'Save' : 'Add berth'}</ActionButton>
                </>
            )}>
            <div className="flex flex-col gap-4">
                <Field label="Site" control={false}>
                    {picking ? (
                        <div className="flex flex-col gap-2">
                            <CatalogueSearch label="Find the site" autoFocus={!berth} onPick={(loc) => { setSite({ id: loc.id, name: loc.name, path: loc.path }); setPicking(false); }} />
                            <div className="flex gap-3">
                                {site && <ActionButton type="button" variant="link" size="sm" onClick={() => setPicking(false)}>Keep {site.name}</ActionButton>}
                                <ActionButton type="button" variant="link" size="sm" onClick={() => { setSite(null); setPicking(false); }} data-testid="berth-no-site">No site</ActionButton>
                            </div>
                        </div>
                    ) : (
                        <div className="flex items-center gap-3 rounded-lg border border-line bg-well px-3 py-2.5" data-testid="berth-site">
                            <i className="fa-solid fa-location-dot text-[12px] text-accent" aria-hidden="true" />
                            <span className="min-w-0 flex-1">
                                <span className="block truncate text-[13.5px] font-semibold text-ink">{site ? site.name : 'No site'}</span>
                                {site?.path && <span className="block truncate font-mono text-[10.5px] text-dim">{pathStops(site.path).join(' · ')}</span>}
                            </span>
                            <ActionButton type="button" variant="link" size="sm" className="max-md:min-h-11" onClick={() => setPicking(true)}>{site ? 'Change' : 'Pick a site'}</ActionButton>
                        </div>
                    )}
                </Field>
                <Field label="Name" required>
                    <TextInput value={name} maxLength={BERTH_NAME_MAX} onChange={(e) => setName(e.target.value)} placeholder="Hangar A" data-testid="berth-name" />
                </Field>
                <div className="grid gap-4 sm:grid-cols-2">
                    <Field label="Largest size it takes" hint={sizeLimitWords(maxSize)}>
                        <Select value={maxSize} onChange={(e) => setMaxSize(e.target.value as HullSize)} data-testid="berth-size">
                            {HULL_SIZES.map((s) => <option key={s} value={s}>{SIZE_WORDS[s]}</option>)}
                        </Select>
                    </Field>
                    <Field label="Holds" hint={capOk ? undefined : `${BERTH_CAPACITY_MIN} to ${BERTH_CAPACITY_MAX} hulls`}>
                        <TextInput type="number" inputMode="numeric" min={BERTH_CAPACITY_MIN} max={BERTH_CAPACITY_MAX} value={capacity} onChange={(e) => setCapacity(e.target.value)} data-testid="berth-capacity" />
                    </Field>
                </div>
                {over > 0 && berth && (
                    <p role="status" className="flex items-start gap-2 rounded-lg border-l-2 border-warn bg-warn/10 px-3 py-2.5 text-[12.5px] leading-[1.5] text-ink" data-testid="berth-over">
                        <i className="fa-solid fa-triangle-exclamation mt-0.5 text-[11px] text-warn" aria-hidden="true" />
                        {berth.name} holds {berth.occupants} now, {over} over this.
                    </p>
                )}
                {big && berth && (
                    <p role="status" className="flex items-start gap-2 rounded-lg border-l-2 border-warn bg-warn/10 px-3 py-2.5 text-[12.5px] leading-[1.5] text-ink" data-testid="berth-oversize">
                        <i className="fa-solid fa-triangle-exclamation mt-0.5 text-[11px] text-warn" aria-hidden="true" />
                        {berth.name} holds a {SIZE_WORDS[big].toLowerCase()} hull now.
                    </p>
                )}
                <Switch label="Long-term storage" checked={storageOnly} onChange={setStorageOnly} />
            </div>
        </Modal>
    );
}
