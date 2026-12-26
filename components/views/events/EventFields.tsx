import React, { useEffect, useState } from 'react';
import apiService from '../../../services/apiService';
import { Field, Select, Switch, TextInput } from '../../shared/ui';
import { EVENT_PLACE_MAX, EVENT_TITLE_MAX } from '../../../lib/events';

/** What the form holds: the words as typed and the start as the datetime-local value in the viewer's zone. */
export interface EventDraft {
    title: string;
    when: string;
    place: string;
    onPublicPage: boolean;
}

/** The public switch's words (1b): its name, and what it does when on. */
export const PUBLIC_SWITCH_LABEL = 'Also show it on our public page';
export const PUBLIC_SWITCH_HINT = 'An open day or a charity drive turns it on; a pub night does not.';

type PlacesRead = { status: 'loading' } | { status: 'ready'; places: Array<{ id: number; name: string }> } | { status: 'error' };

/**
 * One of our places names the WHERE (`places`, org:places:view): the choice fills the words, which stay editable. Read only
 * for a holder; a failed read says so beside the words, never an empty list.
 */
function PlacePick({ onPick }: { onPick: (name: string) => void }) {
    const [read, setRead] = useState<PlacesRead>({ status: 'loading' });
    useEffect(() => {
        let live = true;
        apiService.getStateSubset('places').then(
            (raw: unknown) => {
                const list = (raw as { places?: unknown } | null)?.places;
                const ok = Array.isArray(list) && list.every((p) => typeof (p as { id?: unknown }).id === 'number' && typeof (p as { name?: unknown }).name === 'string');
                if (!live) return;
                setRead(ok
                    ? { status: 'ready', places: (list as Array<{ id: number; name: string; archivedAt?: string | null }>).filter((p) => !p.archivedAt).map((p) => ({ id: p.id, name: p.name })) }
                    : { status: 'error' });
            },
            () => { if (live) setRead({ status: 'error' }); },
        );
        return () => { live = false; };
    }, []);
    if (read.status === 'loading') return null;
    if (read.status === 'error') return <p role="status" className="text-[11.5px] text-mute" data-testid="event-places-unavailable">{"Our places couldn't be loaded."}</p>;
    if (read.places.length === 0) return null;
    return (
        <Select aria-label="Pick one of our places" value="" onChange={(e) => {
            const picked = read.places.find((p) => String(p.id) === e.target.value);
            if (picked) onPick(picked.name);
        }} data-testid="event-place-pick">
            <option value="">One of our places</option>
            {read.places.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
        </Select>
    );
}

/**
 * The fields an event has (1b): what, when, where, and the public switch for whoever may show it. Shared by New event and the
 * page's Change (which takes these and nothing else: the audience never changes). Hidden, never greyed: the place picker
 * without org:places:view, the switch when `showPublic` is false.
 */
export default function EventFields({ draft, onDraft, canPickPlace, showPublic, minWhen }: {
    draft: EventDraft;
    onDraft: (d: EventDraft) => void;
    canPickPlace: boolean;
    showPublic: boolean;
    minWhen?: string;
}) {
    return (
        <>
            <Field label="What is it" required>
                <TextInput value={draft.title} maxLength={EVENT_TITLE_MAX} onChange={(e) => onDraft({ ...draft, title: e.target.value })} placeholder="Friday pub night" data-testid="event-title" />
            </Field>
            <div className="grid gap-4 sm:grid-cols-2">
                <Field label="When" required>
                    <TextInput type="datetime-local" value={draft.when} min={minWhen} onChange={(e) => onDraft({ ...draft, when: e.target.value })} data-testid="event-when" />
                </Field>
                <Field label="Where" required>
                    <TextInput value={draft.place} maxLength={EVENT_PLACE_MAX} onChange={(e) => onDraft({ ...draft, place: e.target.value })} placeholder="Area18, ArcCorp" data-testid="event-place" />
                </Field>
            </div>
            {canPickPlace && <PlacePick onPick={(name) => onDraft({ ...draft, place: name.slice(0, EVENT_PLACE_MAX) })} />}
            {showPublic && (
                <Switch label={PUBLIC_SWITCH_LABEL} hint={PUBLIC_SWITCH_HINT} checked={draft.onPublicPage} onChange={(on) => onDraft({ ...draft, onPublicPage: on })} data-testid="event-public" />
            )}
        </>
    );
}
