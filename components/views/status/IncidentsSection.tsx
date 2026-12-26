import React, { useEffect, useId, useMemo, useState } from 'react';
import { ActionButton, MonoLabel, RowTable, SkeletonRows, type Column } from '../../shared/ui';
import { SKELETON_DELAY_MS } from '../../shared/ui/surface/useShownAfter';
import { useConfig } from '../../../contexts/ConfigContext';
import { useFormatDate } from '../../../contexts/AuthContext';
import {
    COMPONENT_SPEC,
    KIND_SPEC,
    RESOLVED_INCIDENTS_CAP,
    RESOLVED_INCIDENTS_DAYS,
    formatNoticeDay,
    formatNoticeDuration,
    isPlatformComponent,
} from '../../../lib/platformNotices';
import type { PlatformIncidentLine } from '../../../types';

/** How long an incident lasted, or a dash when either end cannot be read (never a duration made up of nothing). */
function lastedWords(line: PlatformIncidentLine): string {
    const from = Date.parse(line.startsAt);
    const to = Date.parse(line.endsAt);
    return Number.isFinite(from) && Number.isFinite(to) ? formatNoticeDuration(to - from) : '·';
}

type IncidentsRead = 'reading' | 'done' | 'failed';

/**
 * The platform's resolved incidents, on What's working. From the `platform_notices` subset, read when the page opens: the
 * last 90 days, newest first, the same audience and component scope as the slot (the server's). "Not read yet" and "couldn't
 * read" are never shown as "no incidents". A list at the org's own cap (RESOLVED_INCIDENTS_CAP) says so; the server's read
 * behind it is one per audience, cut at its own cap before the component scope, and says nothing to the org when it is (it
 * logs). The list holds RESOLVED lines only (a live incident is the top slot's), so its empty state says "resolved".
 */
export default function IncidentsSection() {
    const { platformIncidents, refreshPlatformNotices } = useConfig();
    const fmt = useFormatDate();
    const headingId = useId();
    const [read, setRead] = useState<IncidentsRead>('reading');
    const [attempt, setAttempt] = useState(0);
    // The year is named only when it is not this one ("19 Sep" / "19 Sep 2025"): a clock taken once is enough.
    const [now] = useState(() => Date.now());

    useEffect(() => {
        let live = true;
        refreshPlatformNotices()
            .then(() => { if (live) setRead('done'); })
            .catch(() => { if (live) setRead('failed'); });
        return () => { live = false; };
    }, [refreshPlatformNotices, attempt]);

    const retry = () => {
        setRead('reading');
        setAttempt((n) => n + 1);
    };

    const columns = useMemo<Column<PlatformIncidentLine>[]>(() => [
        {
            key: 'day', header: 'Date', width: '92px', phone: true,
            render: (l) => <span className="font-mono text-[12px] tabular-nums text-mute">{formatNoticeDay(l.startsAt, now, fmt.prefs)}</span>,
        },
        { key: 'what', header: 'Incident', width: 'minmax(0,1fr)', phone: true, render: (l) => <span className="text-ink">{l.title}</span> },
        { key: 'lasted', header: 'Lasted', width: '96px', numeric: true, render: lastedWords },
    ], [now, fmt.prefs]);

    const lines = platformIncidents;

    return (
        <section aria-labelledby={headingId} data-testid="status-incidents" className="space-y-3">
            <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
                <h2 id={headingId} className="text-[15px] font-bold tracking-tight text-ink">Incidents</h2>
                {/* `dim`, not the kit's default `faint`: faint is 4.0:1 on the console's ground, dim 5.3:1. */}
                <MonoLabel size="xs" tone="dim">{`Last ${RESOLVED_INCIDENTS_DAYS} days`}</MonoLabel>
            </div>
            {lines === null ? (
                read === 'failed' ? (
                    <div role="alert" className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-[12px] border border-line bg-panel px-[18px] py-3">
                        <p className="text-[13px] text-ink-2">Couldn’t read incidents.</p>
                        <ActionButton variant="link" size="sm" onClick={retry}>Try again</ActionButton>
                    </div>
                ) : (
                    <SkeletonRows rows={3} bar="h-9" label="Loading incidents" delay={SKELETON_DELAY_MS} className="rounded-[12px] border border-line bg-panel px-[18px] py-3" />
                )
            ) : (
                <>
                    <RowTable<PlatformIncidentLine>
                        columns={columns}
                        rows={lines}
                        rowKey={(l) => l.id}
                        density="compact"
                        caption={`Resolved incidents, last ${RESOLVED_INCIDENTS_DAYS} days`}
                        emptyState={`No resolved incidents in the last ${RESOLVED_INCIDENTS_DAYS} days.`}
                        renderExpanded={(l) => (
                            <dl className="grid gap-y-2">
                                <div>
                                    <MonoLabel as="dt" size="xs" tone="dim">{KIND_SPEC.resolved.stillWorksLabel}</MonoLabel>
                                    <dd className="mt-0.5 text-[12.5px] leading-[1.5] text-ink-2 break-words">{l.stillWorks}</dd>
                                </div>
                                {isPlatformComponent(l.component) && (
                                    <div>
                                        <MonoLabel as="dt" size="xs" tone="dim">Affected</MonoLabel>
                                        <dd className="mt-0.5 text-[12.5px] leading-[1.5] text-ink-2">{COMPONENT_SPEC[l.component].capability}</dd>
                                    </div>
                                )}
                            </dl>
                        )}
                    />
                    {lines.length >= RESOLVED_INCIDENTS_CAP && (
                        <p className="text-[12px] text-mute">{`Showing the latest ${RESOLVED_INCIDENTS_CAP}.`}</p>
                    )}
                </>
            )}
        </section>
    );
}
