import { useState } from 'react';
import type { AcademyPerson } from '../../../../lib/academyReads';

/**
 * The Academy tick lists' ticks (`MemberPicks.tsx` draws them): by member id, kept across searches. A send takes `next` and
 * settles only what it sent: `drop` the ids it sent once they went, `merge` them back over the ticks made while it was out
 * when it was refused. Never a wholesale clear or replace, so a tick made while a send is out is never lost.
 */
export interface MemberTicks {
    ticked: ReadonlyMap<number, AcademyPerson>;
    /** What one send takes: the oldest ticks, at most `max` (a refused send merged back can leave more ticked than that). */
    next: AcademyPerson[];
    toggle: (p: AcademyPerson) => void;
    /** Take these ids out (they were sent). */
    drop: (ids: Iterable<number>) => void;
    /** Put these back (a refused send), first, keeping every tick made since. */
    merge: (sent: Iterable<AcademyPerson>) => void;
}

/** The ticks, by member id, at most `max` (the act's own cap): a tick past it is not taken. */
export function useMemberTicks(max: number): MemberTicks {
    const [ticked, setTicked] = useState<ReadonlyMap<number, AcademyPerson>>(() => new Map());
    return {
        ticked,
        next: [...ticked.values()].slice(0, max),
        toggle: (p) => setTicked((m) => {
            const n = new Map(m);
            if (n.has(p.id)) n.delete(p.id);
            else if (n.size < max) n.set(p.id, p);
            return n;
        }),
        drop: (ids) => {
            const gone = new Set(ids);
            setTicked((m) => new Map([...m].filter(([id]) => !gone.has(id))));
        },
        merge: (sent) => setTicked((m) => {
            const n = new Map([...sent].map((p) => [p.id, p] as const));
            for (const [id, p] of m) if (!n.has(id)) n.set(id, p);
            return n;
        }),
    };
}
