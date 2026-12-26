import { createContext, useContext } from 'react';
import type { ChangelogLink, ReleaseLine } from '../../../../lib/changelog/releases';
import type { CreditPerson } from '../../../../lib/changelog/credits';

/** What every line on the page reads: the reader's facts, the search, and what is open. Provided once by ChangeLogView. */
export interface LinePage {
    affects: (l: ReleaseLine) => boolean;
    people: (l: ReleaseLine) => readonly CreditPerson[];
    link: (l: ReleaseLine) => ChangelogLink | null;
    onOpenLink: (link: ChangelogLink) => void;
    /** The searched words, folded (none while no term is set). */
    words: readonly string[];
    /** The line the reader pressed open (a search draws every line whole, so it is never stored). */
    isOpen: (id: string) => boolean;
    setOpen: (id: string, open: boolean) => void;
    /** The key of the line a notice landed on, or null. */
    landed: string | null;
}

export const LinePageContext = createContext<LinePage | null>(null);

export function useLinePage(): LinePage {
    const page = useContext(LinePageContext);
    if (page === null) throw new Error('useLinePage: no LinePageContext');
    return page;
}
