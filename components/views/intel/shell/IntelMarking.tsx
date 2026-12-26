import React, { useEffect, useState } from 'react';
import { utcClock } from './intelShellModel';

/**
 * The classification marking above Intelligence's module header (1a's band; the UX round-3 reading: a marking, not a header fact, so it never sits in the header's `meta`). It says the
 * level the reader reads at, with the markers they hold, as the canonical string, and the UTC clock the v15 band carried. Quiet tokens: a marking is not a risk, so it wears no state
 * hue. The line in its shipped form: a shield, "Reading at", the canonical string ("SECRET (MED)") in ink on the deepest ground, the clock in dim, never faint. The clock ticks in its
 * own component, so the page around it never re-renders on the second.
 */
function UtcClock() {
    const [now, setNow] = useState(() => new Date());
    useEffect(() => {
        const t = setInterval(() => setNow(new Date()), 1000);
        return () => clearInterval(t);
    }, []);
    return <time dateTime={now.toISOString()} className="tabular-nums">{utcClock(now)}</time>;
}

export default function IntelMarking({ marking }: { marking: string }) {
    return (
        <div
            role="note"
            aria-label="Your clearance"
            data-intel-marking=""
            className="shrink-0 flex min-w-0 items-center justify-between gap-3 border-b border-line-2 bg-ground-2 px-4 py-1.5 md:px-6"
        >
            <p className="flex min-w-0 items-center gap-1.5 truncate font-mono text-[10px] uppercase tracking-[0.18em] text-dim">
                <i aria-hidden="true" className="fa-solid fa-shield-halved text-[10px] text-dim" />
                <span>Reading at</span>
                <span aria-hidden="true">{' · '}</span>
                <span className="truncate font-semibold text-ink" data-intel-marking-level="">{marking}</span>
            </p>
            <p aria-hidden="true" className="max-sm:hidden shrink-0 font-mono text-[10px] uppercase tracking-[0.14em] text-dim">
                <UtcClock />
            </p>
        </div>
    );
}
