import React, { useId, useMemo, useState } from 'react';
import { useDiscardQuestion } from '../../shared/useDiscardQuestion';
import { ActionButton, Modal } from '../../shared/ui';
import Field, { Select, TextArea, TextInput } from '../../shared/ui/surface/Field';
import { useData } from '../../../contexts/DataContext';
import { useNotification } from '../../../contexts/NotificationContext';
import type { OrgPlace, QmLocationType } from '../../../types';
import {
    DESCRIPTION_MAX, NAME_MAX, PLACE_TYPE_LABEL, TOAST_FAILURE, TOAST_SUCCESS,
    errorMessage, placeDescendants, type PlaceAccent,
} from './placeHelpers';
import HullPicker from './HullPicker';
import { useHullPickerOpen } from './useHullPickerOpen';

interface Props {
    /** The place being edited; absent for a new place. */
    place?: OrgPlace | null;
    /** Every place the viewer knows (archived included). Only active ones are offered as a parent. */
    places: readonly OrgPlace[];
    /** Kept for the callers that still pass one (the old store screens): v16 places wear the org accent. */
    accent?: PlaceAccent;
    onClose: () => void;
    /** Called after a successful save, before the modal closes. */
    onSaved: () => void;
}

const TYPE_ORDER: QmLocationType[] = ['hangar', 'station', 'ship', 'custom'];

/**
 * Create or edit an org place, on the kit's Modal. One form for every surface, so they can no longer drift apart. An edit sends
 * only what changed; a parent that was archived after it was set stays selectable, and is sent only if changed. The catalogue pin
 * lives on the Places page (Logistics), where the catalogue can be searched. A ship place names its hull, for a viewer who can
 * read the register; sent only if changed, and never for another kind.
 */
export default function PlaceFormModal({ place, places, onClose, onSaved }: Props) {
    const { rpcAction } = useData();
    const { addToast } = useNotification();
    const editing = !!place;

    const [name, setName] = useState(place?.name ?? '');
    const [type, setType] = useState<QmLocationType>(place?.type ?? 'hangar');
    const [parentId, setParentId] = useState<number | null>(place?.parentId ?? null);
    const [description, setDescription] = useState(place?.description ?? '');
    const [hullId, setHullId] = useState<number | null>(place?.userShipId ?? null);
    const hullPicker = useHullPickerOpen();
    const [submitting, setSubmitting] = useState(false);
    const discardQuestion = useDiscardQuestion();

    const parentOptions = useMemo(() => {
        const blocked = place ? placeDescendants(places, place.id) : new Set<number>();
        if (place) blocked.add(place.id);
        return places.filter(p => !blocked.has(p.id) && (!p.archivedAt || p.id === place?.parentId));
    }, [places, place]);

    const trimmedName = name.trim();
    const valid = trimmedName.length > 0 && trimmedName.length <= NAME_MAX;

    const changes = (): Record<string, unknown> => {
        const desc = description.trim();
        if (!place) {
            return {
                name: trimmedName,
                type,
                ...(parentId != null ? { parentId } : {}),
                ...(desc ? { description: desc } : {}),
                ...(type === 'ship' && hullId != null ? { userShipId: hullId } : {}),
            };
        }
        const out: Record<string, unknown> = {};
        if (trimmedName !== place.name) out.name = trimmedName;
        if (type !== place.type) out.type = type;
        if (parentId !== (place.parentId ?? null)) out.parentId = parentId;
        if (desc !== (place.description ?? '').trim()) out.description = desc || null;
        if (type === 'ship' && hullId !== (place.userShipId ?? null)) out.userShipId = hullId;
        return out;
    };

    const submit = async (e?: React.FormEvent) => {
        e?.preventDefault();
        if (!valid || submitting) return;
        const body = changes();
        if (place && Object.keys(body).length === 0) {
            onClose();
            return;
        }
        setSubmitting(true);
        try {
            if (place) {
                await rpcAction('org:places:update', { placeId: place.id, ...body });
                addToast(`Saved ${trimmedName}`, <i className="fa-solid fa-check" />, TOAST_SUCCESS);
            } else {
                await rpcAction('org:places:create', body);
                addToast(`Added ${trimmedName}`, <i className="fa-solid fa-check" />, TOAST_SUCCESS);
            }
            onSaved();
            onClose();
        } catch (err: unknown) {
            addToast(editing ? "Couldn't save the place" : "Couldn't add the place", <i className="fa-solid fa-xmark" />,
                TOAST_FAILURE, { description: errorMessage(err) });
        } finally {
            setSubmitting(false);
        }
    };

    // An edit holds what the save would send; a new place, anything typed or picked.
    const dirty = !submitting && (place ? Object.keys(changes()).length > 0
        : trimmedName !== '' || description.trim() !== '' || type !== 'hangar' || parentId !== null || hullId !== null);
    const formName = editing ? 'Edit place' : 'New place';
    // The actions sit in the dialog's footer (on a phone it stays at the sheet's foot), tied to the form by its id.
    const formId = useId();
    return (
        <Modal
            open
            onClose={() => { if (!submitting) onClose(); }}
            title={editing ? `Edit ${place?.name ?? 'place'}` : 'New place'}
            eyebrow="Places"
            size="standard"
            dirty={dirty}
            confirmDiscard={discardQuestion}
            footer={(
                <>
                    <ActionButton variant="ghost" onClick={onClose} disabled={submitting}>Cancel</ActionButton>
                    <ActionButton type="submit" form={formId} variant="primary" disabled={!valid || submitting} loading={submitting}>
                        {editing ? 'Save' : 'Add place'}
                    </ActionButton>
                </>
            )}
        >
            <form
                id={formId}
                onSubmit={submit}
                onKeyDown={(e) => {
                    if (e.key !== 'Escape') return;
                    // This form owns Escape: nothing behind it acts on it, and mid-save it does nothing at all.
                    e.preventDefault();
                    e.stopPropagation();
                    // Through the dialog's own close, so held input is asked about first.
                    if (!submitting) e.currentTarget.closest('dialog')?.dispatchEvent(new Event('cancel', { cancelable: true }));
                }}
                aria-label={formName}
                className="flex flex-col gap-4"
            >
                <Field label="Name">
                    <TextInput
                        value={name}
                        onChange={(e) => setName(e.target.value)}
                        placeholder="Main Hangar"
                        maxLength={NAME_MAX}
                        required
                        autoFocus
                    />
                </Field>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <Field label="Type">
                        <Select value={type} onChange={(e) => setType(e.target.value as QmLocationType)}>
                            {TYPE_ORDER.map(t => <option key={t} value={t}>{PLACE_TYPE_LABEL[t]}</option>)}
                        </Select>
                    </Field>
                    <Field label="Parent">
                        <Select value={parentId ?? ''} onChange={(e) => setParentId(e.target.value ? Number(e.target.value) : null)}>
                            <option value="">None</option>
                            {parentOptions.map(p => (
                                <option key={p.id} value={p.id}>{p.archivedAt ? `${p.name} (archived)` : p.name}</option>
                            ))}
                        </Select>
                    </Field>
                </div>
                {hullPicker && type === 'ship' && <HullPicker value={hullId} current={place?.hull ?? null} unread={!!place?.hullUnread} onChange={setHullId} />}
                <Field label="Description">
                    <TextArea value={description} onChange={(e) => setDescription(e.target.value)} rows={2} maxLength={DESCRIPTION_MAX} className="resize-none" />
                </Field>
            </form>
        </Modal>
    );
}
