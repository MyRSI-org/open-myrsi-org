import React, { createContext, use, useMemo, useState } from 'react';

/**
 * Dedicated tiny context for the global search box's query string.
 *
 * This lived in NavigationContext, but it updates on EVERY keystroke of the header
 * search input — which re-rendered all ~40 useNavigation() consumers per character.
 * Only Jump to (which hands a term over) and the Search page (components/views/search) read it, so isolating it
 * here scopes per-keystroke re-renders to just those two components.
 */
interface SearchContextType {
    globalSearchQuery: string;
    setGlobalSearchQuery: (query: string) => void;
}

const SearchContext = createContext<SearchContextType | null>(null);

export const SearchProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
    const [globalSearchQuery, setGlobalSearchQuery] = useState('');
    const value = useMemo(() => ({ globalSearchQuery, setGlobalSearchQuery }), [globalSearchQuery]);
    return <SearchContext value={value}>{children}</SearchContext>;
};

export const useSearch = (): SearchContextType => {
    const ctx = use(SearchContext);
    if (!ctx) throw new Error('useSearch must be used within a SearchProvider');
    return ctx;
};

/** The same, or null outside a provider: for the shell's header field, which a test may render without one. */
export const useSearchMaybe = (): SearchContextType | null => use(SearchContext);
