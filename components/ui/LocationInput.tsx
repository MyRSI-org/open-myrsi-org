import React, { useEffect, useId, useRef, useState } from 'react';
import apiService from '../../services/apiService';
import { useDebouncedValue } from '../../hooks/useDebouncedValue';
import type { PlatformLocation } from '../../types';
import { INPUT_CLASS, useFieldControl } from '../shared/ui/surface/Field';
import { cx } from '../shared/ui/surface/cx';

/**
 * The platform-location search box: a text input that suggests as you type (the tenant RPC
 * `system:search_locations`, debounced) and takes a pick from the list. The input is the
 * Field recipe (`INPUT_CLASS`) with the canvas's accent location-dot before the value, the
 * list is a panel of option rows.
 *
 * Semantics are the combobox pattern: the input is `role="combobox"` over a `role="listbox"`
 * of `role="option"` buttons, driven from the input by `aria-activedescendant` — ArrowDown /
 * ArrowUp move the highlight (wrapping), Enter takes the highlighted suggestion, Escape closes
 * the list, Tab leaves. Every pointer path has a keyboard twin. The accessible name comes from
 * the enclosing Field (its `<label htmlFor>` lands on this input through `useFieldControl()`)
 * or from an `aria-label` a caller passes; the placeholder is never the label.
 */
interface LocationInputProps {
    value: string;
    onChange: (value: string) => void;
    disabled?: boolean;
    /** The input's id. Defaults to the enclosing Field's, so the Field's label names this input. */
    id?: string;
    /** The accessible name when no Field labels it. */
    'aria-label'?: string;
    'aria-describedby'?: string;
    /** A location is never blank at filing (the pre-kit contract), so the default is true. */
    required?: boolean;
    placeholder?: string;
}

const MIN_QUERY_LEN = 2;
const MAX_SUGGESTIONS = 10;
const DEBOUNCE_MS = 250;
const NO_ACTIVE = -1;

const LocationInput: React.FC<LocationInputProps> = ({
    value,
    onChange,
    disabled,
    id: idProp,
    'aria-label': ariaLabel,
    'aria-describedby': ariaDescribedBy,
    required = true,
    placeholder = 'e.g., Stanton > Crusader > Yela > Grim HEX',
}) => {
    const field = useFieldControl();
    const generatedId = useId();
    const id = idProp ?? field.id ?? generatedId;
    const listId = `${id}-listbox`;
    const optionId = (index: number) => `${id}-option-${index}`;

    const [inputValue, setInputValue] = useState(value);
    const [suggestions, setSuggestions] = useState<string[]>([]);
    const [showSuggestions, setShowSuggestions] = useState(false);
    const [loading, setLoading] = useState(false);
    // The highlighted option, driven from the input by the arrow keys; NO_ACTIVE until one is.
    const [active, setActive] = useState(NO_ACTIVE);
    const containerRef = useRef<HTMLDivElement>(null);
    const inputRef = useRef<HTMLInputElement>(null);
    const requestSeqRef = useRef(0);
    // Skip the next debounced search after the user takes a suggestion —
    // setting inputValue programmatically would otherwise re-fire the search
    // and reopen the dropdown.
    const skipNextSearchRef = useRef(false);

    const debouncedQuery = useDebouncedValue(inputValue, DEBOUNCE_MS);

    // Mirror the controlled `value` prop into local edit state. Using the
    // React-sanctioned during-render previous-value sync (instead of an effect)
    // keeps the input in sync when the parent changes `value` without the extra
    // paint of a post-render effect.
    const [prevValue, setPrevValue] = useState(value);
    if (value !== prevValue) {
        setPrevValue(value);
        setInputValue(value);
    }

    useEffect(() => {
        const handleClickOutside = (event: MouseEvent) => {
            if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
                setShowSuggestions(false);
            }
        };
        document.addEventListener('mousedown', handleClickOutside);
        return () => document.removeEventListener('mousedown', handleClickOutside);
    }, []);

    useEffect(() => {
        if (skipNextSearchRef.current) {
            skipNextSearchRef.current = false;
            return;
        }
        const q = debouncedQuery.trim();
        if (q.length < MIN_QUERY_LEN) {
            // Invalidate any in-flight request and clear results. The clear runs
            // in a microtask (not synchronously in the effect body) so it stays
            // a setState-in-callback rather than a synchronous effect setState.
            // The dropdown's visibility is driven by `showSuggestions` (set in
            // the input handler), so the one-microtask delay is not observable.
            const seq = ++requestSeqRef.current;
            void Promise.resolve().then(() => {
                if (seq !== requestSeqRef.current) return;
                setSuggestions([]);
                setActive(NO_ACTIVE);
                setLoading(false);
            });
            return;
        }
        const seq = ++requestSeqRef.current;
        // Show the spinner in a microtask (not synchronously in the effect body)
        // so it stays a setState-in-callback. It still runs before the RPC below
        // resolves, so the "Searching…" state is observable for the same window.
        void Promise.resolve().then(() => {
            if (seq === requestSeqRef.current) setLoading(true);
        });
        // Use the tenant-side RPC (apiService.rpc -> /api/services), NOT
        // portalRpc — /api/portal verifies a Supabase auth token, which tenant
        // users do not have. Calling portalRpc from a tenant subdomain returns
        // 401 and triggers the apiService logout-on-401 handler.
        apiService.rpc('system:search_locations', { query: q, limit: MAX_SUGGESTIONS })
            .then((res: { data?: PlatformLocation[] } | PlatformLocation[] | undefined) => {
                // /api/services wraps the handler return as { success, data: ... }.
                const rows = Array.isArray(res) ? res : (res?.data ?? []);
                if (seq !== requestSeqRef.current) return;
                const labels = (rows || [])
                    .map((r) => (r.path && r.path.length > 0 ? r.path : r.name))
                    .filter((s): s is string => !!s);
                // Dedupe — different rows can share a path string in edge cases.
                setSuggestions(Array.from(new Set(labels)).slice(0, MAX_SUGGESTIONS));
                // A fresh list has no highlight until the user moves onto one.
                setActive(NO_ACTIVE);
            })
            .catch((err) => {
                if (seq !== requestSeqRef.current) return;
                console.warn('[LocationInput] search failed:', err?.message);
                setSuggestions([]);
                setActive(NO_ACTIVE);
            })
            .finally(() => {
                if (seq === requestSeqRef.current) setLoading(false);
            });
    }, [debouncedQuery]);

    // Keep the highlighted option in view as the arrows walk the list (a no-op where the
    // platform has no scrollIntoView, as in jsdom).
    useEffect(() => {
        if (active === NO_ACTIVE) return;
        const el = document.getElementById(`${id}-option-${active}`);
        if (el && typeof el.scrollIntoView === 'function') el.scrollIntoView({ block: 'nearest' });
    }, [active, id]);

    const handleInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
        const text = e.target.value;
        setInputValue(text);
        onChange(text);
        setShowSuggestions(text.trim().length >= MIN_QUERY_LEN);
        setActive(NO_ACTIVE);
    };

    const close = () => {
        setShowSuggestions(false);
        setActive(NO_ACTIVE);
    };

    const pick = (suggestion: string) => {
        skipNextSearchRef.current = true;
        setInputValue(suggestion);
        onChange(suggestion);
        setSuggestions([]);
        close();
        // A pointer pick keeps the caret where the typing was; a keyboard pick never lost it.
        inputRef.current?.focus();
    };

    const showDropdown = showSuggestions && (loading || suggestions.length > 0);
    const activeIndex = active >= 0 && active < suggestions.length ? active : NO_ACTIVE;

    const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
        // An IME confirming a composition sends Enter too; that one is the composition's, not ours.
        if (e.nativeEvent.isComposing) return;
        const count = suggestions.length;
        switch (e.key) {
            case 'ArrowDown':
                if (count === 0) return;
                e.preventDefault();
                if (!showSuggestions) {
                    setShowSuggestions(true);
                    setActive(0);
                    return;
                }
                setActive(activeIndex === NO_ACTIVE ? 0 : (activeIndex + 1) % count);
                return;
            case 'ArrowUp':
                if (count === 0) return;
                e.preventDefault();
                if (!showSuggestions) {
                    setShowSuggestions(true);
                    setActive(count - 1);
                    return;
                }
                setActive(activeIndex <= 0 ? count - 1 : activeIndex - 1);
                return;
            case 'Enter':
                // Only a highlighted suggestion is taken here; otherwise Enter stays the form's.
                if (showDropdown && activeIndex !== NO_ACTIVE) {
                    e.preventDefault();
                    pick(suggestions[activeIndex]);
                }
                return;
            case 'Escape':
                // Close the list and keep the key: the dialog around a form must not read this
                // Escape as its own (the close watcher honours a prevented keydown).
                if (showDropdown) {
                    e.preventDefault();
                    e.stopPropagation();
                    close();
                }
                return;
            case 'Tab':
                if (showDropdown) close();
                return;
            default:
                return;
        }
    };

    return (
        <div className="relative w-full" ref={containerRef}>
            {/* The canvas's location-dot, in the org accent, before the value (Clients 4a). */}
            <i className="fa-solid fa-location-dot absolute left-3 top-1/2 -translate-y-1/2 text-[12px] text-accent pointer-events-none" aria-hidden="true" />
            <input
                ref={inputRef}
                id={id}
                type="text"
                role="combobox"
                aria-autocomplete="list"
                aria-expanded={showDropdown}
                aria-controls={showDropdown && suggestions.length > 0 ? listId : undefined}
                aria-activedescendant={showDropdown && activeIndex !== NO_ACTIVE ? optionId(activeIndex) : undefined}
                aria-label={ariaLabel}
                aria-describedby={cx(field.describedBy, ariaDescribedBy) || undefined}
                aria-invalid={field.invalid || undefined}
                aria-required={required || undefined}
                required={required || undefined}
                value={inputValue}
                onChange={handleInputChange}
                onKeyDown={handleKeyDown}
                onFocus={() => setShowSuggestions(inputValue.trim().length >= MIN_QUERY_LEN)}
                placeholder={placeholder}
                disabled={disabled}
                autoComplete="off"
                className={cx(INPUT_CLASS, 'pl-9')}
            />
            {showDropdown && (
                <div className="absolute z-10 w-full mt-1 bg-panel border border-line rounded-lg shadow-lift max-h-60 overflow-y-auto">
                    {loading && suggestions.length === 0 && (
                        <div role="status" className="px-3 py-2 text-[13px] text-faint italic">
                            <i className="fa-solid fa-spinner fa-spin mr-2" aria-hidden="true" /> Searching…
                        </div>
                    )}
                    {suggestions.length > 0 && (
                        <div role="listbox" id={listId} aria-label="Location suggestions">
                            {suggestions.map((suggestion, index) => (
                                <button
                                    key={suggestion}
                                    type="button"
                                    role="option"
                                    id={optionId(index)}
                                    aria-selected={index === activeIndex}
                                    // The list is driven from the input (aria-activedescendant); the
                                    // options are never tab stops, and a press does not steal the caret.
                                    tabIndex={-1}
                                    onMouseDown={(e) => e.preventDefault()}
                                    onClick={() => pick(suggestion)}
                                    className={cx(
                                        'block w-full text-left px-3 py-2 text-[13px] cursor-pointer transition-colors',
                                        index === activeIndex ? 'bg-ghost text-ink' : 'text-mute hover:bg-ghost hover:text-ink',
                                    )}
                                >
                                    {suggestion}
                                </button>
                            ))}
                        </div>
                    )}
                </div>
            )}
        </div>
    );
};

export default LocationInput;
