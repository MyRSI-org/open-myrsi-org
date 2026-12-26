import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useRequests } from '../../../../contexts/RequestsContext';
import { useData } from '../../../../contexts/DataContext';
import { useConfig } from '../../../../contexts/ConfigContext';
import { useNavActions } from '../../../../contexts/useNavActions';
import type { RequestOrigin } from '../../../../contexts/NavigationContext';
import { useDocumentGround } from '../../../../hooks/useDocumentGround';
import { UrgencyLevel, type HydratedServiceRequest } from '../../../../types';
import { isActiveStatus, isOverPickup, requestWord, windowCounts } from '../../../../lib/requestStates';
import { timeAgoShort, urgencyTone } from '../../operations/requests/requestStyles';
import { SkeletonRows } from '../../../shared/ui';
import { SKELETON_DELAY_MS } from '../../../shared/ui/surface/useShownAfter';
import { WidgetRow, WidgetEmpty, WidgetMore, WidgetUnread, type WidgetChip } from '../widgetKit';
import type { HomeWidgetBodyProps } from '../widgetRegistry';
import { capRows, factChip, refOf, serviceGlyph, statusChip, toneOf } from './rowHelpers';

/** dispatch-3: a request opened from Home goes back to Home. */
const HOME_ORIGIN: RequestOrigin = { label: 'Home' };

/**
 * OPEN QUEUE (dispatchers and triage — the registry gates it; design 1a): the open rows, critical first and then newest (the old
 * RequestsPanel's sort). "Open" is the requests board's own word — every ACTIVE status (`isActiveStatus`), the same set `requestCounts.open`
 * counts, so the strip's number and these rows agree. The rail is the urgency; the icon is the org's glyph for the service in its stored
 * colour; the chips are OVERDUE when the pickup clock ran past its target; ALERT, the queue's and the detail's hue for the same fact. None
 * open says "clear" only over a read of the requests that answered this session (their window's meta landed) and whose window is whole:
 * before it, the skeleton labelled "Reading the queue" (the widget asks once where nothing brought them); a read that landed nothing, the
 * unavailable line with Try again; a window the server cut, what it holds and no "clear". An ask that a newer read overtook is told nothing,
 * and that newer read's failure goes to its own caller, so the wait is bounded: no window landed within OPEN_QUEUE_READ_BOUND_MS of the ask
 * is the unavailable line with Try again too (a window landing later still draws).
 *
 * Past five rows, how many more are open: the held rows' own count while the window is whole, the server's head count over a
 * cut window (`windowCounts`, the rule Home's strip and the queue read, kept fresh by `watchRequestCounts` while the widget is
 * up, as the strip did), and over a cut window not yet counted only what is held, as a floor ("4+ more open").
 */
export const OPEN_QUEUE_READ_BOUND_MS = 15_000;

const parse = (iso: string | null | undefined): number => {
    const t = iso ? Date.parse(iso) : NaN;
    return Number.isFinite(t) ? t : 0;
};

export default function OpenQueueWidget({ now }: HomeWidgetBodyProps) {
    const { hydratedServiceRequests, requestsMeta, requestCounts, watchRequestCounts } = useRequests();
    const { refreshRequests } = useData();
    const { serviceTypes } = useConfig();
    const { viewRequestDetails } = useNavActions();

    // The icon's stored colour fitted for the ground the page wears (rowHelpers serviceGlyph).
    const ground = useDocumentGround();
    const glyphFor = useCallback((serviceType: string) => serviceGlyph(serviceTypes, serviceType, ground), [serviceTypes, ground]);

    const open = useMemo<HydratedServiceRequest[]>(() => hydratedServiceRequests
        .filter((r) => isActiveStatus(r.status))
        .sort((a, b) => {
            const aCrit = a.urgency === UrgencyLevel.Critical ? 0 : 1;
            const bCrit = b.urgency === UrgencyLevel.Critical ? 0 : 1;
            if (aCrit !== bCrit) return aCrit - bCrit;
            return parse(b.createdAt) - parse(a.createdAt);
        }),
    [hydratedServiceRequests]);

    const { shown, total, held } = capRows(open);
    const counted = useMemo(
        () => windowCounts(hydratedServiceRequests, now, requestsMeta ?? null, requestCounts ?? null).counts?.open ?? null,
        [hydratedServiceRequests, now, requestsMeta, requestCounts],
    );
    useEffect(() => watchRequestCounts(), [watchRequestCounts]);
    // The whole open figure past the rows shown; never fewer than the rows held. Not counted: what is held, as a floor.
    const more = counted === null ? held : Math.max(counted - shown.length, held);
    const moreWords = counted === null ? `${held.toLocaleString('en-GB')}+ more open` : `${more.toLocaleString('en-GB')} more open`;

    // The requests read: asked once here when nothing has landed the window yet, and again on Try again. Only a read that
    // failed says the queue couldn't be read: one a newer read overtook keeps the wait until that one answers.
    const [asked, setAsked] = useState<'no' | 'out' | 'done'>('no');
    // The bound runs from the newest ask; a window that lands first takes it away (drawn over it either way).
    const boundRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const read = useCallback(() => {
        if (boundRef.current !== null) clearTimeout(boundRef.current);
        const bound = new Promise<void>((done) => { boundRef.current = setTimeout(() => { boundRef.current = null; done(); }, OPEN_QUEUE_READ_BOUND_MS); });
        const answered = new Promise<void>((settled) => {
            void Promise.resolve(refreshRequests({ onFailed: () => settled() })).then(undefined, () => settled());
        });
        return Promise.race([answered, bound]).then(() => setAsked('done'));
    }, [refreshRequests]);
    const askedRef = useRef(false);
    useEffect(() => {
        if (requestsMeta || askedRef.current) return;
        askedRef.current = true;
        void read();
    }, [requestsMeta, read]);
    const retry = useCallback(() => { setAsked('out'); void read(); }, [read]);
    useEffect(() => {
        if (!requestsMeta || boundRef.current === null) return;
        clearTimeout(boundRef.current);
        boundRef.current = null;
    }, [requestsMeta]);
    useEffect(() => () => { if (boundRef.current !== null) clearTimeout(boundRef.current); }, []);

    if (total === 0) {
        if (!requestsMeta) {
            return asked === 'done'
                ? <WidgetUnread words="The queue couldn't be read." onRetry={retry} />
                : <SkeletonRows rows={3} bar="h-9" label="Reading the queue" delay={SKELETON_DELAY_MS} className="px-[17px] py-4" />;
        }
        if (requestsMeta.saturated) return <WidgetEmpty>{`None open in the latest ${requestsMeta.returned.toLocaleString('en-GB')} requests.`}</WidgetEmpty>;
        return <WidgetEmpty>The queue is clear.</WidgetEmpty>;
    }

    return (
        <div className="flex flex-col">
            {shown.map((r) => {
                const crew = (r.assignedMemberIds ?? []).length;
                const chips: WidgetChip[] = [];
                if (isOverPickup(r, now)) chips.push(factChip('OVERDUE', 'alert'));
                chips.push(statusChip(requestWord(r)));
                const tone = toneOf(urgencyTone(r.urgency));
                const age = timeAgoShort(r.createdAt, now);
                const filed = age === 'now' ? 'FILED JUST NOW' : `FILED ${age.toUpperCase()} AGO`;
                const glyph = glyphFor(r.serviceType);
                return (
                    <WidgetRow
                        key={r.id}
                        data-testid="widget-row"
                        rail={tone}
                        icon={glyph.icon}
                        iconStyle={glyph.style}
                        title={r.location ? `${r.serviceType} · ${r.location}` : r.serviceType}
                        meta={`${refOf(r.id)} · ${r.urgency.toUpperCase()} · ${filed} · ${crew > 0 ? `${crew} CREW` : 'NO CREW'}`}
                        chips={chips}
                        onOpen={() => viewRequestDetails(r, HOME_ORIGIN)}
                    />
                );
            })}
            {more > 0 && <WidgetMore>{moreWords}</WidgetMore>}
        </div>
    );
}
