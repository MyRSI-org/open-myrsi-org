import React, { useCallback, useMemo } from 'react';
import { useAuth } from '../../../../contexts/AuthContext';
import { useRequests } from '../../../../contexts/RequestsContext';
import { useOperations } from '../../../../contexts/OperationsContext';
import { useConfig } from '../../../../contexts/ConfigContext';
import { useNavActions } from '../../../../contexts/useNavActions';
import type { RequestOrigin } from '../../../../contexts/NavigationContext';
import { useDocumentGround } from '../../../../hooks/useDocumentGround';
import { useOperationsRead } from '../../../../hooks/useOperationsRead';
import { OperationStatus, type HydratedOperation, type HydratedServiceRequest } from '../../../../types';
import { isActiveStatus, pickupRemainingMs, requestWord } from '../../../../lib/requestStates';
import { SkeletonRows } from '../../../shared/ui';
import { SKELETON_DELAY_MS } from '../../../shared/ui/surface/useShownAfter';
import { WidgetRow, WidgetEmpty, WidgetMore, WidgetUnread, type WidgetChip } from '../widgetKit';
import type { HomeWidgetBodyProps } from '../widgetRegistry';
import { capRows, factChip, plural, refOf, serviceGlyph, spanWord, statusChip } from './rowHelpers';

/** dispatch-3: a request opened from Home goes back to Home. */
const HOME_ORIGIN: RequestOrigin = { label: 'Home' };

/**
 * MY ASSIGNED WORK (design 1a): the active requests the viewer is crewed on and the operations
 * they hold a seat in — one list, requests first (a request has a clock; an operation has a
 * start time). The rail is the STATUS tone (the registry's hue for the word); the icon is the
 * org's own glyph for the service, in the service's stored colour (org data, applied at
 * runtime; the meta names the viewer's part; LEAD with the crew count, or RESPONDER with the
 * lead's name. Over the pickup target is ALERT on every surface — the queue, the detail and
 * here — one fact, one hue. An operation row: accent rail, crosshairs, the op's type and
 * location, the status word.
 *
 * Nothing is "nothing assigned" only once the operations half has landed too; a read of it that failed says so under the
 * requests held, with Try again. A viewer sent no operations has none here. Past five rows, how many more ("3 more
 * assigned to you"), the count Home's strip drew before the Bridge; while operations are still being read or could not be
 * read, a floor ("3+ more"), never an exact figure over a half not held.
 */

type Row =
    | { kind: 'request'; request: HydratedServiceRequest; sortAt: number }
    | { kind: 'operation'; operation: HydratedOperation; sortAt: number };

const parse = (iso: string | null | undefined): number => {
    const t = iso ? Date.parse(iso) : NaN;
    return Number.isFinite(t) ? t : 0;
};

export default function AssignedWorkWidget({ now }: HomeWidgetBodyProps) {
    const { currentUser } = useAuth();
    const { hydratedServiceRequests } = useRequests();
    const { operations } = useOperations();
    const read = useOperationsRead({ ask: true });
    const { serviceTypes } = useConfig();
    const { viewRequestDetails, viewOperationDetails } = useNavActions();
    const me = currentUser?.id ?? null;

    // The icon's stored colour fitted for the ground the page wears (rowHelpers serviceGlyph).
    const ground = useDocumentGround();
    const glyphFor = useCallback((serviceType: string) => serviceGlyph(serviceTypes, serviceType, ground), [serviceTypes, ground]);

    const rows = useMemo<Row[]>(() => {
        if (me === null) return [];
        const mine: Row[] = hydratedServiceRequests
            .filter((r) => isActiveStatus(r.status) && (r.assignedMemberIds ?? []).includes(me))
            .map((request) => ({ kind: 'request', request, sortAt: parse(request.createdAt) }));
        const ops: Row[] = operations
            .filter((op) => (op.status === OperationStatus.Active || op.status === OperationStatus.Scheduled)
                && (op.participants ?? []).some((p) => p.userId === me && !p.timeLeft))
            .map((operation) => ({ kind: 'operation', operation, sortAt: parse(operation.scheduledStart ?? operation.activeStartTime ?? operation.createdAt) }));
        // Requests first (they carry a clock), newest first; then operations by their start.
        mine.sort((a, b) => b.sortAt - a.sortAt);
        ops.sort((a, b) => a.sortAt - b.sortAt);
        return [...mine, ...ops];
    }, [hydratedServiceRequests, operations, me]);

    const { shown, total, held } = capRows(rows);

    // Operations not held yet, or not read: the rows held are only part of the whole, so the more line is a floor.
    const floor = read.state === 'loading' || read.state === 'unavailable';
    const unread = read.state === 'unavailable' ? <WidgetUnread words="Operations couldn't be read." onRetry={read.retry} /> : null;
    if (total === 0 && unread) return unread;
    if (total === 0 && read.state === 'loading') return <SkeletonRows rows={3} bar="h-9" label="Reading your work" delay={SKELETON_DELAY_MS} className="px-[17px] py-4" />;
    if (total === 0) return <WidgetEmpty>Nothing is assigned to you.</WidgetEmpty>;

    return (
        <div className="flex flex-col">
            {shown.map((row) => {
                if (row.kind === 'request') {
                    const r = row.request;
                    const isLead = r.leadResponderId === me;
                    const crew = (r.assignedMemberIds ?? []).length;
                    const leadName = r.leadResponder?.name;
                    const part = isLead
                        ? `LEAD · ${plural(crew, 'RESPONDER').toUpperCase()}`
                        : leadName ? `RESPONDER · LEAD ${leadName.toUpperCase()}` : `RESPONDER · ${plural(crew, 'RESPONDER').toUpperCase()}`;
                    const status = statusChip(requestWord(r));
                    const chips: WidgetChip[] = [];
                    const remaining = pickupRemainingMs(r, now);
                    // The clock stops at acceptance: a running "N LEFT" only while nobody has taken it;
                    // a pickup that ran over stays a fact on the row, as the queue prints it.
                    if (remaining !== null && remaining < 0) chips.push(factChip('OVERDUE', 'alert'));
                    else if (remaining !== null && !r.acceptedAt) chips.push(factChip(`${spanWord(remaining)} LEFT`, 'ok'));
                    chips.push(status);
                    const glyph = glyphFor(r.serviceType);
                    return (
                        <WidgetRow
                            key={`req-${r.id}`}
                            data-testid="widget-row"
                            rail={status.tone}
                            icon={glyph.icon}
                            iconStyle={glyph.style}
                            title={r.location ? `${r.serviceType} · ${r.location}` : r.serviceType}
                            meta={`${refOf(r.id)} · ${part}`}
                            chips={chips}
                            onOpen={() => viewRequestDetails(r, HOME_ORIGIN)}
                        />
                    );
                }
                const op = row.operation;
                const where = op.locationText || op.location?.name || null;
                const meta = ['OPERATION', op.type ? String(op.type).toUpperCase() : 'OP', where ? where.toUpperCase() : null].filter(Boolean).join(' · ');
                return (
                    <WidgetRow
                        key={`op-${op.id}`}
                        data-testid="widget-row"
                        rail="accent"
                        icon="fa-crosshairs"
                        iconTone="accent"
                        title={op.name}
                        meta={meta}
                        chips={[statusChip(op.status)]}
                        onOpen={() => viewOperationDetails(op)}
                    />
                );
            })}
            {held > 0 && <WidgetMore>{`${held.toLocaleString('en-GB')}${floor ? '+' : ''} more assigned to you`}</WidgetMore>}
            {unread}
        </div>
    );
}
