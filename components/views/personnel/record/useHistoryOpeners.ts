import { useEffect, useMemo, useRef } from 'react';
import { useNavActions } from '../../../../contexts/useNavActions';
import { useNotification } from '../../../../contexts/NotificationContext';
import { LINK_FAILED_MESSAGE, LINK_REFUSED_MESSAGE, useOpenLinkSettled } from '../../../../hooks/useOpenNotificationLink';
import { ENTITY_ID, ENTITY_VIEWS, UUID_ID } from '../../../../lib/addressable';
import { caseLink, judgmentLink } from '../../../../lib/governmentLinks';
import { canOpenGovernmentAddress } from '../../../../lib/navManifest';
import { preloadView } from '../../../../lib/screenPreload';
import { canOpenView } from '../../../../lib/viewGates';
import type { HydratedOperation } from '../../../../types';
import { dropHandedRead, readOperationForAddress } from '../../operations/addressRead';
import type { HistoryOpeners } from './HistoryStream';
import { useViewGate } from './useViewGate';

/**
 * A history row opens what it lists, as the HR self tabs it replaced did, through the gated
 * openers the rest of the app uses; nothing here decides who may see what.
 *  - a request through its address (`?view=request-detail&request=<id>`), the bell's resolver: the
 *    permission-gated by-id read, and only the row asked for opens;
 *  - an operation through the read an address opens it by (`readOperationForAddress`: the record's own
 *    `operation:get_details`, the by-id `operation_detail` only where a refusal could say something else),
 *    handed to the record as its first answer, then the operation view with it selected; a refusal or a
 *    failure is a toast and the record stays.
 * Each press starts the screen's code beside its read (lib/screenPreload.ts: code only, never data), so nothing waits
 * on the code after the read lands, and an operation opens whole on ONE read: before, the press read the by-id row,
 * then the code loaded, then the record read itself again. An operation opens only while the record that asked is on
 * screen and no later press was made. An operation's and a request's opener settle once the press has landed or been
 * refused, so the row can show it is under way until then (HistoryEntry). Each opener exists only where the viewer may
 * open that view (hidden, never a dead control).
 */
export function useHistoryOpeners(): HistoryOpeners {
    const { viewOperationDetails } = useNavActions();
    const { addToast } = useNotification();
    const openSettled = useOpenLinkSettled();
    const gate = useViewGate();
    const requests = canOpenView('request-detail', gate);
    const operations = canOpenView('operation-detail', gate);
    // As the address asks it: only an operations:manage holder may be sent an invitation's card.
    const mayHoldInvite = gate.hasPermission('operations:manage');
    const aliveRef = useRef(true);
    const pressRef = useRef(0);
    useEffect(() => {
        aliveRef.current = true;
        return () => { aliveRef.current = false; };
    }, []);
    const government = canOpenView('government', gate);
    // w6: the header's unit opens its page by address, behind the org chart's gate (the page's read decides the rest).
    const units = canOpenView('unit-detail', gate);
    // A judgment or a court case opens by its address for any member who is not a Client while Government is on (the
    // case-only frame's ONE rule); the record's read decides what it shows.
    const court = canOpenGovernmentAddress({ kind: 'judgment' }, gate);

    return useMemo<HistoryOpeners>(() => {
        const refuse = (message: string) => addToast(message, null, '', { variant: 'warning' });
        const openLink = (link: string) => { void openSettled(link); };
        return {
            request: requests
                ? (id: string) => {
                    if (!ENTITY_ID.request.re.test(id)) return;
                    preloadView(ENTITY_VIEWS.request);
                    return openSettled(`?view=request-detail&request=${ENTITY_ID.request.normalise(id)}`);
                }
                : undefined,
            operation: operations
                ? (id: string) => {
                    if (!UUID_ID.re.test(id)) return;
                    const want = UUID_ID.normalise(id);
                    const press = ++pressRef.current;
                    const stillWanted = () => aliveRef.current && pressRef.current === press;
                    preloadView(ENTITY_VIEWS.operation);
                    return readOperationForAddress(want, { mayHoldInvite, stillWanted }).then(
                        (row: unknown) => {
                            // Only the operation asked for opens: null, an envelope or another id is a refusal.
                            const isTheRow = !!row && typeof row === 'object' && String((row as { id?: unknown }).id).toLowerCase() === want;
                            if (isTheRow && stillWanted()) {
                                viewOperationDetails(row as HydratedOperation);
                                return;
                            }
                            dropHandedRead(want);
                            if (stillWanted()) refuse(LINK_REFUSED_MESSAGE);
                        },
                        () => { if (stillWanted()) refuse(LINK_FAILED_MESSAGE); },
                    );
                }
                : undefined,
            // A Government post opens its office record through its address (the gated resolver, as a request does).
            office: government
                ? (id: number) => {
                    if (!Number.isSafeInteger(id) || id <= 0) return;
                    openLink(`?view=government&page=overview&office=${id}`);
                }
                : undefined,
            unit: units
                ? (id: number) => {
                    if (Number.isSafeInteger(id) && id > 0) openLink(`?view=unit-detail&unit=${id}`);
                }
                : undefined,
            judgment: court
                ? (id: string) => {
                    if (UUID_ID.re.test(id)) openLink(judgmentLink(UUID_ID.normalise(id)));
                }
                : undefined,
            courtCase: court
                ? (id: string) => {
                    if (UUID_ID.re.test(id)) openLink(caseLink(UUID_ID.normalise(id)));
                }
                : undefined,
        };
    }, [requests, operations, government, units, court, mayHoldInvite, openSettled, viewOperationDetails, addToast]);
}
