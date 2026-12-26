import React, { useCallback, useRef, useState } from 'react';
import { useAuth } from '../../../../contexts/AuthContext';
import { useData } from '../../../../contexts/DataContext';
import { useNotification } from '../../../../contexts/NotificationContext';
import { isClientTier } from '../../../../lib/clientTier';
import { moduleOn } from '../../../../lib/modules';
import { intelAct, wordsOf } from '../intelClient';
import { boundedPlace, placePayload, type FilePlace } from '../file/subjectPick';
import LogSightingModal, { type EncounterContext } from './LogSightingModal';

/**
 * Whether this viewer may log an encounter from a door outside Intelligence: what the header's own Log sighting is offered
 * on (`intel:create`, Intelligence on, never a Client by the system Client ROLE ID). The server holds the same line on
 * `intel:log_encounter`; this only keeps the door out of sight for a viewer it would refuse (hidden, never greyed).
 */
export function useMayLogEncounter(): boolean {
    const { currentUser, hasPermission } = useAuth();
    const { orgMeta } = useData();
    return !!currentUser && !isClientTier(currentUser, orgMeta) && moduleOn(orgMeta?.features, 'intel') && hasPermission('intel:create');
}

/**
 * The one encounter gesture behind any door (the MDT peek, the live op, the debrief): `open` it with what the door knows and
 * draw `sheet` once. The sheet mounts only while open, so a door costs its host nothing until used.
 */
export function useEncounterSheet(): { may: boolean; open: (context?: EncounterContext) => void; sheet: React.ReactNode } {
    const may = useMayLogEncounter();
    const [context, setContext] = useState<EncounterContext | null>(null);
    const open = useCallback((c: EncounterContext = {}) => setContext(c), []);
    const close = useCallback(() => setContext(null), []);
    const sheet = may && context ? <LogSightingModal open context={context} onClose={close} /> : null;
    return { may, open, sheet };
}

export interface SeenNowContext {
    handle: string;
    kind: 'person' | 'org';
    place?: FilePlace;
    requestId?: string;
}

/**
 * SEEN NOW on the dispatch strip. One tap files the encounter through the one writer, `intel:log_encounter` (the writer
 * dates it now and marks it first-hand; it goes live UNVERIFIED), then a toast says so with Undo, which is the filer's
 * own take-back (`intel:withdraw_report`; the record stays on the file as withdrawn). A handle in flight is held in
 * `pending`, so a second tap never files twice.
 */
export function useSeenNow(): { may: boolean; pending: ReadonlySet<string>; file: (c: SeenNowContext) => void } {
    const may = useMayLogEncounter();
    const { addToast } = useNotification();
    const inFlightRef = useRef(new Set<string>());
    const [pending, setPending] = useState<ReadonlySet<string>>(() => new Set());

    const undo = useCallback((reportId: string) => {
        intelAct('intel:withdraw_report', { reportId })
            .then(() => addToast('Encounter taken back', null, '', { variant: 'success', description: 'It stays on the file as withdrawn.' }))
            .catch((err: unknown) => addToast('It was not taken back', null, '', { variant: 'error', description: wordsOf(err, 'Try again from the subject\'s file.') }));
    }, [addToast]);

    const file = useCallback((c: SeenNowContext) => {
        const handle = c.handle.trim();
        const key = handle.toLowerCase();
        if (!may || key === '' || inFlightRef.current.has(key)) return;
        inFlightRef.current.add(key);
        setPending(new Set(inFlightRef.current));
        const place = boundedPlace(c.place);
        intelAct<{ id?: unknown } | null>('intel:log_encounter', {
            handle,
            subjectKind: c.kind,
            ...placePayload(place),
            ...(c.requestId ? { requestId: c.requestId } : {}),
        })
            .then((r) => {
                const id = typeof r?.id === 'string' ? r.id : null;
                const where = place && 'text' in place ? ` at ${place.text}` : place && 'name' in place ? ` at ${place.name}` : '';
                addToast('Encounter logged', <i className="fa-solid fa-eye" />, '', {
                    variant: 'success',
                    description: `${handle}, seen now${where}. It waits for an officer to accept it.`,
                    ...(id ? { action: { label: 'Undo', onClick: () => undo(id) } } : {}),
                });
            })
            .catch((err: unknown) => addToast('It was not logged', null, '', { variant: 'error', description: wordsOf(err, 'Try again.') }))
            .finally(() => {
                inFlightRef.current.delete(key);
                setPending(new Set(inFlightRef.current));
            });
    }, [may, addToast, undo]);

    return { may, pending, file };
}
