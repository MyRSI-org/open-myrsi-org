import React, { useCallback, useId, useMemo, useRef } from 'react';
import { useConfig } from '../../../../../contexts/ConfigContext';
import { useFormatDate } from '../../../../../contexts/AuthContext';
import type { CapabilityRow } from '../../../../../lib/capabilityStatus';
import { ActionButton, PlatformNotice } from '../../../../shared/ui';
import ServerHealth from '../../../../open/ServerHealth';
import ConsolePage from '../shell/ConsolePage';
import { useNow } from '../shell/useNow';
import { StatusBoard, type StatusBoardProps } from '../../../status/StatusView';
import IncidentsSection from '../../../status/IncidentsSection';
import type { ConsolePageRenderProps } from '../registry/types';
import { incidentOfRow, openIncidents, remedyFor } from './whatsWorkingModel';

// The open band takes focus when a row's link hands it over: an inset ring in the platform's violet (the band wears no org accent).
const INCIDENT_FOCUS = 'outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-platform ground-light:focus-visible:outline-platform-deep';

export interface WhatsWorkingPageProps extends ConsolePageRenderProps {
    /** The status read (tests stand in for it). */
    read?: StatusBoardProps['read'];
    /** Pins the clock (tests). */
    now?: number;
}

/**
 * What's working in the Admin console, Connections › What's working, on the console's own gate (admin:access,
 * lib/adminConsole/pages.ts). The member's board (components/views/status/StatusView.tsx `StatusBoard`: the same read, the same
 * five rows and their words, the parts behind each, which the server gives admin:access) with what to do under each row that is
 * not normal (whatsWorkingModel.ts), the incidents still open above it, each row an open incident took linking to it, and the
 * resolved incidents under it. Members without the console keep the `status` view (the band's pointer decides,
 * components/ui/PlatformNoticeSlot.tsx).
 */
export default function WhatsWorkingPage({ page, read, now: pinnedNow }: WhatsWorkingPageProps) {
    const { platformNotices } = useConfig();
    const fmt = useFormatDate();
    const clock = useNow();
    const nowMs = pinnedNow ?? clock;
    const headingId = useId();
    const open = useMemo(() => openIncidents(platformNotices, nowMs), [platformNotices, nowMs]);
    const openRef = useRef<HTMLElement>(null);

    const showIncident = useCallback((id: string) => {
        const el = Array.from(openRef.current?.querySelectorAll<HTMLElement>('[data-incident-id]') ?? []).find((b) => b.dataset.incidentId === id);
        if (!el) return;
        el.scrollIntoView?.({ block: 'nearest' });
        el.focus({ preventScroll: true });
    }, []);

    const remedy = useCallback((row: CapabilityRow) => {
        const words = remedyFor(row);
        const incident = incidentOfRow(row, open);
        if (words === null && incident === null) return null;
        return (
            <div data-remedy="" className="mt-2 flex flex-wrap items-baseline gap-x-3 gap-y-1">
                {words !== null && (
                    <p className="text-[12.5px] leading-[1.5] text-ink break-words">
                        <span className="font-semibold">What to do: </span>
                        {words}
                    </p>
                )}
                {incident !== null && (
                    <ActionButton variant="link" size="sm" className="max-md:min-h-11" data-incident-link="" onClick={() => showIncident(incident.id)}>
                        See the incident
                    </ActionButton>
                )}
            </div>
        );
    }, [open, showIncident]);

    return (
        <ConsolePage page={page} explainer="Each part of MyRSI as your members meet it, and what to do while one is down." footnoteVerb="see">
            <div className="space-y-6">
                {open.length > 0 && (
                    <section ref={openRef} aria-labelledby={headingId} data-testid="open-incidents" className="space-y-3">
                        <h2 id={headingId} className="text-[15px] font-bold tracking-tight text-ink">Open incidents</h2>
                        {open.map((n) => (
                            <PlatformNotice
                                key={n.id}
                                notice={n}
                                now={nowMs}
                                prefs={fmt.prefs}
                                variant="card"
                                tabIndex={-1}
                                data-incident-id={n.id}
                                className={INCIDENT_FOCUS}
                            />
                        ))}
                    </section>
                )}
                <div className="space-y-4">
                    <StatusBoard read={read} now={pinnedNow} remedy={remedy} />
                </div>
                <ServerHealth />
                <IncidentsSection />
            </div>
        </ConsolePage>
    );
}
