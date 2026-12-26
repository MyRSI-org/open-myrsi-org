import React, { useMemo, useState } from 'react';
import { useAuth, useFormatDate } from '../../../contexts/AuthContext';
import { useData } from '../../../contexts/DataContext';
import { useNavActions } from '../../../contexts/useNavActions';
import { useNotification } from '../../../contexts/NotificationContext';
import { ActionButton, PageBar, Select } from '../../shared/ui';
import { fromZonedDatetimeValue, toZonedDatetimeValue } from '../../../lib/time';
import type { EventAudience } from '../../../lib/events';
import { EventPostedUnread, useEventActs } from '../../../hooks/useEvents';
import EventFields, { type EventDraft } from './EventFields';
import { AUDIENCE_WORDS, discordWords, errWords } from './eventsModel';

/** The words a field left empty is refused with, before anything is sent. */
export const CREATE_MISSING = 'Say what it is, when and where.';

/**
 * v16 Events EB: New event (`?view=event-new`, behind operations:create where DashboardApp renders it). What, when, where
 * (words; a holder of org:places:view may pick one of our places, which fills the words), who for (Everyone in the org; A
 * unit, only when the org has units; Allies too, only when a partner holds joint operations both ways and that read landed),
 * the public switch only for admin:config:branding and never on a unit's event, then Post it. The poster is told what Discord
 * answered.
 */
export default function EventCreate() {
    const { hasPermission } = useAuth();
    const { openOperations, viewEvent } = useNavActions();
    const { addToast } = useNotification();
    const { units = [] } = useData() as unknown as { units?: Array<{ id: number; name: string }> };
    const fmt = useFormatDate();
    const { post } = useEventActs();
    const minWhen = useMemo(() => toZonedDatetimeValue(new Date().toISOString(), fmt.prefs), [fmt.prefs]);
    const [draft, setDraft] = useState<EventDraft>({ title: '', when: '', place: '', onPublicPage: false });
    const [audience, setAudience] = useState<EventAudience>('org');
    const [unitId, setUnitId] = useState<number | null>(null);
    const [busy, setBusy] = useState(false);
    const [refusal, setRefusal] = useState<string | null>(null);

    const sortedUnits = useMemo(() => [...units].sort((a, b) => a.name.localeCompare(b.name)), [units]);
    const offersUnit = sortedUnits.length > 0;
    const audiences: EventAudience[] = ['org', ...(offersUnit ? ['unit' as const] : [])];
    // A choice the viewer can no longer make (the partner read changed under them) falls back to the org.
    const chosen: EventAudience = audiences.includes(audience) ? audience : 'org';
    const showPublic = hasPermission('admin:config:branding') && chosen !== 'unit';

    const submit = async (e: React.FormEvent) => {
        e.preventDefault();
        if (busy) return;
        const startsAt = fromZonedDatetimeValue(draft.when, fmt.prefs);
        const title = draft.title.trim();
        const placeLabel = draft.place.trim();
        if (!title || !placeLabel || !startsAt || (chosen === 'unit' && unitId === null)) {
            setRefusal(chosen === 'unit' && unitId === null && title && placeLabel && startsAt ? 'Choose the unit.' : CREATE_MISSING);
            return;
        }
        setBusy(true);
        setRefusal(null);
        try {
            const res = await post({
                title, startsAt, placeLabel, audience: chosen,
                ...(chosen === 'unit' && unitId !== null ? { unitId } : {}),
                onPublicPage: showPublic && draft.onPublicPage,
            });
            const discord = discordWords(res.event, res.discord);
            addToast(discord ? `Event posted. ${discord}` : 'Event posted.', null, '', { variant: res.discord === 'failed' || res.discord === 'unconfirmed' ? 'warning' : 'success' });
            viewEvent(res.event.id);
        } catch (err) {
            // It landed: leave the form (a second press would post it twice) for the Events tab, which reads it again.
            if (err instanceof EventPostedUnread) {
                addToast('Event posted.', null, '', { variant: 'warning', description: "Its page couldn't be opened. It is on the Events tab." });
                openOperations('events');
                return;
            }
            setRefusal(errWords(err));
            setBusy(false);
        }
    };

    return (
        <div className="h-full flex flex-col min-h-0 bg-ground" data-testid="event-create">
            <PageBar
                icon="fa-calendar-day"
                crumbs={[
                    { label: 'Operations', onClick: () => openOperations(null), hideNarrow: true },
                    { label: 'Events', onClick: () => openOperations('events') },
                    { label: 'New event' },
                ]}
            />
            <div className="flex-1 min-h-0 overflow-y-auto">
                <form onSubmit={submit} noValidate className="mx-auto flex w-full max-w-[560px] flex-col gap-4 px-4 py-6 md:px-0" aria-label="New event">
                    <EventFields draft={draft} onDraft={setDraft} canPickPlace={hasPermission('org:places:view')} showPublic={showPublic} minWhen={minWhen} />
                    <fieldset className="flex flex-col gap-2" data-testid="event-audience">
                        <legend className="mb-1 text-[12.5px] font-medium text-ink-2">Who is it for</legend>
                        <div className="flex flex-wrap gap-2">
                            {audiences.map((a) => (
                                <label key={a} className={`inline-flex min-h-11 cursor-pointer items-center gap-2 rounded-full border px-3.5 text-[13px] md:min-h-9 ${chosen === a ? 'border-accent-line bg-accent-soft text-ink' : 'border-line text-ink-2 hover:border-line-strong'}`}>
                                    <input type="radio" name="event-audience" value={a} checked={chosen === a} onChange={() => setAudience(a)} className="sr-only" />
                                    {AUDIENCE_WORDS[a]}
                                </label>
                            ))}
                        </div>
                        {chosen === 'unit' && (
                            <Select aria-label="The unit" value={unitId ?? ''} onChange={(e) => setUnitId(e.target.value ? Number(e.target.value) : null)} data-testid="event-unit">
                                <option value="">Choose the unit</option>
                                {sortedUnits.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
                            </Select>
                        )}
                    </fieldset>
                    {refusal && <p role="alert" className="text-[12.5px] text-risk" data-testid="event-refusal">{refusal}</p>}
                    <div className="flex items-center gap-3 pt-1">
                        <ActionButton type="submit" loading={busy} data-testid="event-post">Post it</ActionButton>
                    </div>
                </form>
            </div>
        </div>
    );
}
