import React, { useState } from 'react';
import { useSearchMaybe } from '../../contexts/SearchContext';
import { KitSearch } from '../shared/ui/surface/FilterBar';
import { SEARCH_Q_MAX } from '../../lib/search/parseQuery';
import { PILL, PILL_ICON } from './shellPill';

// =============================================================================
// On a phone there is no ⌘K, so the entry point is a field in the header. Under md only, across the bar itself (a second row
// under the bar cost a phone ~57px before any content). Its opener is the avatar menu's Search row, which draws the field
// and focuses it inside the tap itself: iOS raises the keyboard only for a focus inside the gesture, so a field focused
// after a page change or a code load would leave the member tapping twice. Enter (the phone keyboard's Search key) hands the
// term to the Search page in memory (SearchContext), never the address bar, and opens it; an empty Enter opens it empty. Esc
// or Close folds the field and drops the term, focus back on the avatar; leaving it folds it and keeps the term for the next
// opening. The shell decides who sees it (never a Client: search is not theirs) and draws none on the Search page (its own
// field is the one surface). It stays mounted while folded, so the kept term survives.
// =============================================================================

/** The close's 44px target: the pill's own height (styles/surfaces.css) is unlayered, so a utility class cannot raise it. */
const TARGET: React.CSSProperties = { height: '2.75rem', minWidth: '2.75rem' };

interface HeaderSearchFieldProps {
    /** Whether the field is across the bar (the Header owns it: the menu's Search row opens it). */
    open: boolean;
    /** The field's input, which the opener focuses inside its own tap. */
    fieldRef: React.RefObject<HTMLInputElement | null>;
    /** Fold the field; `focusBack` hands focus to the avatar, the menu that opened it. */
    onFold: (focusBack: boolean) => void;
    onOpenSearch: () => void;
}

export default function HeaderSearchField({ open, fieldRef, onFold, onOpenSearch }: HeaderSearchFieldProps) {
    const search = useSearchMaybe();
    const [term, setTerm] = useState('');
    if (!search || !open) return null;

    const fold = (focusBack: boolean) => {
        setTerm('');
        onFold(focusBack);
    };
    const submit = (e: React.FormEvent) => {
        e.preventDefault();
        search.setGlobalSearchQuery(term.trim());
        fold(false);
        onOpenSearch();
    };

    return (
        // Across the whole bar (the header is its containing block), so nothing is drawn under the bar.
        <form
            role="search"
            aria-label="Search"
            onSubmit={submit}
            onKeyDown={(e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); fold(true); } }}
            onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) onFold(false); }}
            className="absolute inset-0 z-10 flex items-center gap-2 bg-chrome px-3 md:hidden"
            data-testid="header-search-field"
        >
            <KitSearch
                inputRef={fieldRef}
                value={term}
                onChange={setTerm}
                placeholder="Search people, records and pages"
                label="Search the org"
                maxLength={SEARCH_Q_MAX}
                enterKeyHint="search"
                autoComplete="off"
                spellCheck={false}
                className="flex-1"
            />
            {/* A press here never takes focus from the field, so the close lands before the field could fold on blur. */}
            <button type="button" onPointerDown={(e) => e.preventDefault()} onClick={() => fold(true)} aria-label="Close search" className={PILL} style={TARGET}>
                <i className={`fa-solid fa-xmark ${PILL_ICON}`} aria-hidden="true" />
            </button>
        </form>
    );
}
