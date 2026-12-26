import { createContext, use } from 'react';
import type { RecentsScope } from '../../hooks/useSearchRecents';
import type { QuickFindCandidate } from '../../lib/search/quickFind';
import type { WikiPage } from '../../types';

/**
 * What Jump to may offer beside its destinations, and how it opens one (components/layout/JumpToSources.tsx
 * provides it around Jump to). Outside a provider Jump to offers destinations alone and holds no recents.
 */
export interface JumpToSourcesValue {
    /** Read by the palette while it is open, and built at the first read: a landing with the palette shut builds nothing. */
    readonly candidates: readonly QuickFindCandidate[];
    /** The Wiki tree the browser holds (only pages this reader may read): inside the Wiki they lead, ranked as the Wiki ranks them. */
    wikiPages?: readonly WikiPage[];
    openLink: (link: string) => void;
    scope: RecentsScope | null;
}

const JumpToSourcesContext = createContext<JumpToSourcesValue | null>(null);

/** The sources, or null outside the provider. */
export const useJumpToSources = (): JumpToSourcesValue | null => use(JumpToSourcesContext);

/** The provider itself: JumpToSources fills it from the app's contexts; a test hands it a value. */
export const JumpToSourcesValueProvider = JumpToSourcesContext.Provider;
