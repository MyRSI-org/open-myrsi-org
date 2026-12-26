import React from 'react';
import { useNow } from '../../../../hooks/useNow';
import { missionClock } from './runModel';

/**
 * The mission clock ("00:42:18" since go-live), ticking on its own each second so the rest of RUN only
 * re-reads the time on its own slower clock. Text only: nothing moves under reduced motion either.
 */
export default function LiveClock({ start, className, testId }: { start: string | null | undefined; className?: string; testId?: string }) {
    const now = useNow(1000).getTime();
    return <span className={className} data-testid={testId}>{missionClock(start, now)}</span>;
}
