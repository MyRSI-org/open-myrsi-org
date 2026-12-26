import React from 'react';
import Field, { Select } from '../../shared/ui/surface/Field';
import type { QmLocation } from '../../../types';
import { landRegister } from '../fleet/fleetReads';
import { hullTitle } from '../fleet/fleetModel';
import { BlockSkeleton, Unavailable } from '../fleet/shell/states';
import { useFleetRead } from '../fleet/useFleetRead';
import { placeHullWords } from './placeHelpers';

/**
 * Which hull a ship place is. The options are the register as this viewer reads it, less a Private hull (their own is on the list; the server
 * refuses it, and a place would name it to every store reader) and a retired one. Drawn only for a viewer who can read the register with
 * Fleet on (`useHullPickerOpen.ts`), hidden for anyone else, never greyed. A read that fails says so; nothing is sent.
 */
export default function HullPicker({ value, current = null, unread = false, onChange }: {
    value: number | null;
    /** The hull the place names now, for when the register's window does not carry it. */
    current?: QmLocation['hull'];
    /** The place names a hull the read could not check: never "No hull named". Left as it is, nothing is sent. */
    unread?: boolean;
    onChange: (id: number | null) => void;
}) {
    const read = useFleetRead('fleet_register', landRegister);
    if (read.state.status === 'loading') return <BlockSkeleton rows={1} label="Loading the hulls" />;
    const hulls = read.state.status === 'ok' && read.state.data.hulls.status === 'ok' ? read.state.data.hulls : null;
    if (!hulls) return <Unavailable what="the hulls" onRetry={read.reload} />;
    const options = hulls.rows.filter((h) => h.claimLevel !== 'private' && !h.archived);
    const missing = current && current.id === value && !options.some((h) => h.id === current.id) ? current : null;
    return (
        <Field label="Hull" hint={hulls.hullsMeta.saturated ? `The list shows its first ${hulls.hullsMeta.returned} hulls.` : undefined}>
            <Select value={value ?? ''} onChange={(e) => onChange(e.target.value ? Number(e.target.value) : null)} data-testid="place-hull-picker">
                <option value="">{unread ? 'Hull could not be read' : 'No hull named'}</option>
                {missing && <option value={missing.id}>{placeHullWords(missing)}</option>}
                {options.map((h) => <option key={h.id} value={h.id}>{h.name && h.ship ? `${h.name} · ${h.ship.name}` : hullTitle(h)}</option>)}
            </Select>
        </Field>
    );
}

/** The place's rail: the hull it names, or in plain words that it could not be read, with no name. Fleet off, or none named: nothing. */
export function PlaceHullFact({ place, fleetOn }: { place: Pick<QmLocation, 'hull' | 'hullUnread'>; fleetOn: boolean }) {
    if (!fleetOn || (!place.hull && !place.hullUnread)) return null;
    return (
        <>
            <dt className="text-dim">Hull</dt>
            {place.hull
                ? <dd className="text-ink truncate" data-testid="place-hull">{placeHullWords(place.hull)}</dd>
                : <dd className="text-ink-2" data-testid="place-hull-unread">Could not be read</dd>}
        </>
    );
}
