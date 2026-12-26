import React, { useEffect, useMemo, useRef, useState, useCallback } from 'react';
import { useData } from '../../contexts/DataContext';
import { useDebouncedValue } from '../../hooks/useDebouncedValue';

// Generic minimum shape every result must satisfy. Concrete results may
// carry many more fields; the combobox only needs id/name/source.
export interface ComboboxItem {
    id: number;
    name: string;
    source?: string;
    [key: string]: any;
}

interface Props<T extends ComboboxItem> {
    /** RPC action name, e.g. 'qm:search_catalog' or 'warehouse:search_catalog'. */
    rpcName: string;
    /** Currently selected item, or null. */
    value: T | null;
    onChange: (item: T | null) => void;
    /** Default scope. 'both' searches custom + platform; 'custom' is org only. */
    initialScope?: 'custom' | 'platform' | 'both';
    /** When true, exposes an inline 'Include platform catalog' checkbox so
     *  the user can flip scope without leaving the combobox. */
    showScopeToggle?: boolean;
    placeholder?: string;
    /** Soft cap on results; server enforces a hard cap of 200. */
    limit?: number;
    /** Extra text shown right under the input (e.g. "Pick a commodity"). */
    helpText?: string;
    /** Optional custom row renderer. Defaults to name + source badge + category. */
    renderItem?: (item: T) => React.ReactNode;
    /** Disable the input entirely. */
    disabled?: boolean;
    /** Show a small clear (×) button when a value is selected. */
    allowClear?: boolean;
    /** Items to show in the dropdown when the query is empty. Useful for
     *  surfacing the org's existing custom catalog up-front so callers don't
     *  have to type to see what they already have. Suppressed when scope is
     *  'platform' (the toggled-to-platform-only mode is a deliberate search
     *  intent, not a browse intent). */
    defaultItems?: T[];
    /** Label shown above the default-items list in the dropdown. */
    defaultItemsLabel?: string;
    /** False: focus alone (a dialog opening on this field) leaves the list shut; a click, typing or ArrowDown opens it. */
    openOnFocus?: boolean;
}

const SOURCE_BADGE: Record<string, string> = {
    custom: 'bg-accent-soft text-ink border-accent-line',
    platform: 'bg-well text-mute border-line',
};

export default function CatalogSearchCombobox<T extends ComboboxItem>({
    rpcName,
    value,
    onChange,
    initialScope = 'both',
    showScopeToggle = false,
    placeholder = 'Search catalog…',
    limit = 50,
    helpText,
    renderItem,
    disabled = false,
    allowClear = true,
    defaultItems,
    defaultItemsLabel = 'Your org catalog',
    openOnFocus = true,
}: Props<T>) {
    const { rpcAction } = useData();

    const [query, setQuery] = useState('');
    const [scope, setScope] = useState<'custom' | 'platform' | 'both'>(initialScope);
    const [open, setOpen] = useState(false);
    const [results, setResults] = useState<T[]>([]);
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [highlight, setHighlight] = useState(0);

    const debouncedQuery = useDebouncedValue(query.trim(), 300);
    const containerRef = useRef<HTMLDivElement>(null);
    const inputRef = useRef<HTMLInputElement>(null);
    const requestSeqRef = useRef(0);

    // Click-outside to close.
    useEffect(() => {
        if (!open) return;
        const onDoc = (e: MouseEvent) => {
            if (!containerRef.current) return;
            if (!containerRef.current.contains(e.target as Node)) setOpen(false);
        };
        document.addEventListener('mousedown', onDoc);
        return () => document.removeEventListener('mousedown', onDoc);
    }, [open]);

    // When the debounced query clears, reset the search state synchronously
    // during render (React-sanctioned previous-value sync) instead of in an
    // effect. The async search effect below only runs for non-empty queries.
    const [prevDebouncedQuery, setPrevDebouncedQuery] = useState(debouncedQuery);
    if (debouncedQuery !== prevDebouncedQuery) {
        setPrevDebouncedQuery(debouncedQuery);
        if (!debouncedQuery) {
            setResults([]);
            setError(null);
            setLoading(false);
        }
    }

    // Fire the search whenever the debounced query or scope changes.
    useEffect(() => {
        if (!open) return;
        if (!debouncedQuery) return;
        const seq = ++requestSeqRef.current;
        // Run the whole search (including the "begin" loading/error reset)
        // inside an async function. The pre-await resets still apply before
        // paint, preserving the spinner UX, while the setState calls no longer
        // sit directly in the effect body.
        void (async () => {
            setLoading(true);
            setError(null);
            try {
                const rows: any = await rpcAction(rpcName, { query: debouncedQuery, source: scope, limit });
                if (seq !== requestSeqRef.current) return; // stale
                setResults(Array.isArray(rows) ? rows : []);
                setHighlight(0);
            } catch (err: any) {
                if (seq !== requestSeqRef.current) return;
                setError(err?.message || 'Search failed');
                setResults([]);
            } finally {
                if (seq === requestSeqRef.current) setLoading(false);
            }
        })();
    }, [debouncedQuery, scope, open, rpcAction, rpcName, limit]);

    const handleSelect = useCallback((item: T) => {
        onChange(item);
        setQuery(item.name);
        setOpen(false);
    }, [onChange]);

    // When the query is empty we surface the caller-provided defaultItems
    // (e.g. the org's custom catalog). Suppressed when the user has narrowed
    // scope to platform-only — that's a deliberate search intent, not browse.
    const showDefaults = !debouncedQuery && (defaultItems?.length ?? 0) > 0 && scope !== 'platform';
    const visibleItems: T[] = debouncedQuery ? results : (showDefaults ? (defaultItems as T[]) : []);

    const handleKey = (e: React.KeyboardEvent<HTMLInputElement>) => {
        if (!open) {
            if (e.key === 'ArrowDown') { setOpen(true); e.preventDefault(); }
            return;
        }
        if (e.key === 'ArrowDown') {
            setHighlight((h) => Math.min(visibleItems.length - 1, h + 1));
            e.preventDefault();
        } else if (e.key === 'ArrowUp') {
            setHighlight((h) => Math.max(0, h - 1));
            e.preventDefault();
        } else if (e.key === 'Enter') {
            const pick = visibleItems[highlight];
            if (pick) { handleSelect(pick); e.preventDefault(); }
        } else if (e.key === 'Escape') {
            // The list closes, not the dialog around it: the key's default (a <dialog>'s close watcher) is held only while it is open.
            e.preventDefault();
            e.stopPropagation();
            setOpen(false);
        }
    };

    const showClear = allowClear && (value || query);
    const displayValue = useMemo(() => {
        if (open) return query;
        return value?.name ?? query;
    }, [open, query, value]);

    const renderRow = (item: T, index: number) => {
        const active = index === highlight;
        const badgeClass = item.source ? SOURCE_BADGE[item.source] || 'bg-well text-mute border-line' : null;
        return (
            <button
                type="button"
                key={`${item.source || 'x'}-${item.id}`}
                onMouseDown={(e) => { e.preventDefault(); handleSelect(item); }}
                onMouseEnter={() => setHighlight(index)}
                className={`w-full text-left px-3 py-2 flex items-center gap-2 ${active ? 'bg-accent-soft' : 'hover:bg-ghost'} transition-colors`}
            >
                <span className="text-[13px] text-ink truncate flex-1">{item.name}</span>
                {item.category && (
                    <span className="text-[10px] text-mute font-mono uppercase tracking-widest truncate max-w-[40%]">
                        {item.category}
                    </span>
                )}
                {badgeClass && (
                    <span className={`text-[9px] font-mono uppercase tracking-widest px-1.5 py-0.5 rounded-sm border ${badgeClass}`}>
                        {item.source}
                    </span>
                )}
            </button>
        );
    };

    return (
        <div ref={containerRef} className="relative">
            <div className="flex items-center gap-2">
                <div className="flex-1 relative">
                    <input
                        ref={inputRef}
                        type="text"
                        value={displayValue}
                        onChange={(e) => { setQuery(e.target.value); if (!open) setOpen(true); if (value) onChange(null); }}
                        onFocus={() => { if (openOnFocus) setOpen(true); }}
                        onClick={() => setOpen(true)}
                        onKeyDown={handleKey}
                        placeholder={placeholder}
                        disabled={disabled}
                        className="w-full bg-well border border-line rounded-lg pl-9 pr-9 py-[11px] text-[13px] text-ink placeholder:text-mute outline-hidden focus-visible:border-accent-line disabled:opacity-40"
                    />
                    <i className="fa-solid fa-search absolute left-3 top-1/2 -translate-y-1/2 text-dim text-xs" aria-hidden="true" />
                    {showClear && (
                        <button
                            type="button"
                            onClick={() => { onChange(null); setQuery(''); setResults([]); inputRef.current?.focus(); }}
                            className="absolute right-2 top-1/2 -translate-y-1/2 text-dim hover:text-ink text-xs"
                            aria-label="Clear"
                        >
                            <i className="fa-solid fa-xmark" />
                        </button>
                    )}
                </div>
                {showScopeToggle && (
                    <label className="flex items-center gap-1.5 text-[11px] font-mono uppercase tracking-widest text-mute whitespace-nowrap cursor-pointer select-none">
                        <input
                            type="checkbox"
                            checked={scope !== 'custom'}
                            onChange={(e) => setScope(e.target.checked ? 'both' : 'custom')}
                            className="accent-accent"
                        />
                        Platform
                    </label>
                )}
            </div>
            {helpText && <p className="text-[11.5px] text-mute mt-1">{helpText}</p>}

            {open && (
                <div className="absolute z-50 mt-1 w-full bg-panel border border-line-strong rounded-lg shadow-lift max-h-80 overflow-y-auto">
                    {!debouncedQuery && showDefaults && (
                        <>
                            <div className="px-3 py-2 bg-well text-[10px] font-mono uppercase tracking-widest text-accent sticky top-0 border-b border-line-2">
                                {defaultItemsLabel} · {visibleItems.length}
                            </div>
                            <div className="divide-y divide-line-2">
                                {visibleItems.map((r, i) => (renderItem ? renderItem(r) : renderRow(r, i)))}
                            </div>
                        </>
                    )}
                    {!debouncedQuery && !showDefaults && (
                        <div className="px-3 py-3 text-xs text-mute">Start typing to search…</div>
                    )}
                    {debouncedQuery && loading && (
                        <div className="px-3 py-3 text-xs text-mute flex items-center gap-2">
                            <i className="fa-solid fa-spinner animate-spin" /> Searching…
                        </div>
                    )}
                    {debouncedQuery && !loading && error && (
                        <div className="px-3 py-3 text-xs text-risk">{error}</div>
                    )}
                    {debouncedQuery && !loading && !error && results.length === 0 && (
                        <div className="px-3 py-3 text-xs text-mute">
                            No matches{showScopeToggle && scope === 'custom' ? '. Try expanding to the game catalogue.' : '.'}
                        </div>
                    )}
                    {debouncedQuery && results.length > 0 && (
                        <div className="divide-y divide-line-2">
                            {results.map((r, i) => (renderItem ? renderItem(r) : renderRow(r, i)))}
                        </div>
                    )}
                </div>
            )}
        </div>
    );
}
