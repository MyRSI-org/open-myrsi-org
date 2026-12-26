import React from 'react';
import type { ServiceRequestStatus } from '../../../types';
import { CLIENT_STOPS, clientLitStops, clientStop, clientStopTimes } from '../../../lib/clientThread';
import { isTerminalStatus } from '../../../lib/requestStates';
import { formatUserTime, type FormatPrefs } from '../../../lib/time';
import { MonoLabel } from '../../shared/ui';
import { cx } from '../../shared/ui/surface/cx';

/**
 * SENT · SEEN · COMING · DONE with the time each was reached (direction A's stops, on the live card and the request's own
 * page). A stop the row passed is ok, the stop it is at wears the caller's hue, and one it has not reached is unlit. The lit
 * stops are the ones the row actually passed (`clientLitStops`): a request stood down before anyone moved lights SENT and
 * DONE, never COMING. A time is the row's own (`clientStopTimes`), never a guess; a stop still ahead of an open request
 * reads "Not yet", and one a closed request never reached reads nothing.
 */

export type StopsTone = 'info' | 'ok' | 'warn' | 'mute';

const BAR: Record<StopsTone, string> = { info: 'bg-info', ok: 'bg-ok', warn: 'bg-warn', mute: 'bg-dim' };

interface StopsRow {
    status: ServiceRequestStatus;
    createdAt: string;
    triagedAt?: string | null;
    acceptedAt?: string | null;
    closedAt?: string | null;
    statusHistory?: ReadonlyArray<{ status: ServiceRequestStatus; updatedAt: string }> | null;
}

const ClientStops: React.FC<{ request: StopsRow; tone: StopsTone; prefs: FormatPrefs; className?: string }> = ({ request, tone, prefs, className }) => {
    const here = clientStop(request.status);
    const lit = new Set(clientLitStops(request));
    const times = clientStopTimes(request);
    const closed = isTerminalStatus(request.status);
    return (
        <ol className={cx('grid grid-cols-4 gap-2', className)} aria-label="Progress">
            {CLIENT_STOPS.map((s) => {
                const on = lit.has(s.stop);
                const current = s.stop === here;
                const at = times[s.stop];
                return (
                    <li key={s.stop} aria-current={current ? 'step' : undefined} data-lit={on ? '' : undefined} className="flex min-w-0 flex-col gap-2">
                        <span aria-hidden className={cx('h-1 w-full rounded-full', current ? BAR[tone] : on ? 'bg-ok' : 'bg-line')} />
                        <span className="flex flex-wrap items-baseline justify-between gap-x-1.5 gap-y-1">
                            <MonoLabel size="xs" tone={current ? tone : on ? 'mute' : 'dim'} className="leading-none">{s.label}</MonoLabel>
                            <span className="font-mono text-[11px] leading-none text-dim tabular-nums" data-testid="stop-time">
                                {on && at ? <time dateTime={at}>{formatUserTime(at, prefs)}</time> : !on && !closed ? 'Not yet' : null}
                            </span>
                        </span>
                    </li>
                );
            })}
        </ol>
    );
};

export default ClientStops;
