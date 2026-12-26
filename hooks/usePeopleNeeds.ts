import { createContext, use, useEffect } from 'react';
import { readNeedsYou, type NeedsYouRead } from '../components/views/peopleOps/needsYouRead';

/**
 * The member's own `people_needs_you`, read once for everyone who draws it on one opening of Home: the rail (with the strip's
 * figure and the bell, which follow the feed) and the People Ops widget. Opening Home always has an answer read for THAT opening:
 * the sign-in's own read where the member landed on Home, else a new one. Leaving the page spends whatever was read on it, landed
 * or still out, so nobody is handed an answer from before what they did since (hooks/useActionRequired.ts holds the read and the
 * rule). `again` (Try again, a refocus) always reads.
 */
export type AskPeopleNeeds = (again: boolean) => Promise<NeedsYouRead>;

export interface PeopleNeedsShare {
    /** The member reads People Ops: a Client, a signed-out viewer and a member without it ask nothing. */
    reader: boolean;
    ask: AskPeopleNeeds;
    /** Home has closed: its answer is not the next opening's. */
    spend: () => void;
    /**
     * People Ops' first read on a boot straight onto it: the bell's own ask of that boot, People Ops' read with its Open
     * marks, whichever of the two comes first; handed once, while it is out or started within PEOPLE_NEEDS_SHARED_MS, and
     * never after the member has left the page. Null: People Ops reads for itself.
     */
    takePeopleOps: () => Promise<NeedsYouRead> | null;
}

/** Within one opening a part that arrives later (the widget, added while arranging) takes an answer whose read started this recently. */
export const PEOPLE_NEEDS_SHARED_MS = 10_000;

export const PeopleNeedsContext = createContext<PeopleNeedsShare | null>(null);

// Home's read: the widget counts, it never draws Open, so the mark is not asked.
const readItself: AskPeopleNeeds = () => readNeedsYou('home');

/** People Ops' first read of a mount: the boot's shared read where there is one (null: read for itself, as outside the provider). */
export const usePeopleOpsBootRead = (): (() => Promise<NeedsYouRead> | null) | null => {
    const share = use(PeopleNeedsContext);
    return share?.reader ? share.takePeopleOps : null;
};

/** The widget's ask. Outside ActionRequiredProvider it is the plain read. */
export const useAskPeopleNeeds = (): AskPeopleNeeds => use(PeopleNeedsContext)?.ask ?? readItself;

/** Home's rail is on screen (it always is while Home is): the opening has its read, whatever widgets the member keeps. */
export function usePeopleNeedsOnOpening(): void {
    const share = use(PeopleNeedsContext);
    const reader = share?.reader === true;
    const ask = share?.ask;
    const spend = share?.spend;
    useEffect(() => {
        if (!reader || !ask || !spend) return undefined;
        // A failed read clears the feed's item where it is held; the widget says its own.
        void ask(false).catch(() => undefined);
        return spend;
    }, [reader, ask, spend]);
}
