import React, { useEffect, useId, useState } from 'react';
import type { IntelIndexRow } from '../../../../lib/intelReads';
import { useDebouncedValue } from '../../../../hooks/useDebouncedValue';
import { TextInput } from '../../../shared/ui';
import StandingMark from '../../../shared/ui/surface/StandingMark';
import { cx } from '../../../shared/ui/surface/cx';
import { readIntel } from '../../intel/intelClient';
import { SUGGEST_DEBOUNCE_MS, SUGGEST_MAX, SUGGEST_MIN, SUGGEST_PAGE_SIZE, indexQuery, landLookupPage, searchWords } from './mdtLookup';

interface HandleSearchProps {
    value: string;
    onChange: (v: string) => void;
    /** A handle to look up: what was typed (the form's submit) or a suggestion chosen. */
    onSubmit: (handle: string) => void;
    /** The viewer reads the Index (`intel:view`): without it nothing is suggested and nothing is read. */
    reads: boolean;
    label: string;
    placeholder: string;
    /** The form's own submit button. */
    button: React.ReactNode;
    /** A magnifier inside the field, on its left. */
    leadingIcon?: boolean;
    className?: string;
    inputClassName?: string;
    'data-testid'?: string;
}

type Found = { q: string; rows: IntelIndexRow[] | 'failed' };
/** No list (one array, so a render with nothing to show never reads as a new answer). */
const NONE: IntelIndexRow[] = [];

/**
 * An RSI handle field that suggests the subjects on file the viewer may already read while it is typed: from SUGGEST_MIN
 * letters, once the typing settles, through the Index's own search (`intel_index`, the reader's listing rule on the
 * server), SUGGEST_MAX at most. A combobox: arrows move through the list, Enter opens the one chosen (or looks up what was
 * typed), Escape closes it. A read that fails shows no list and claims nothing.
 */
export default function HandleSearch({ value, onChange, onSubmit, reads, label, placeholder, button, leadingIcon = false, className, inputClassName, 'data-testid': testId }: HandleSearchProps) {
    const listId = useId();
    const [open, setOpen] = useState(false);
    const [active, setActive] = useState(-1);
    const typed = value.trim();
    const query = useDebouncedValue(typed, SUGGEST_DEBOUNCE_MS);
    const [found, setFound] = useState<Found | null>(null);
    const searching = reads && open && query.length >= SUGGEST_MIN;
    useEffect(() => {
        if (!searching) return undefined;
        let live = true;
        readIntel(indexQuery(searchWords(query), SUGGEST_PAGE_SIZE)).then(
            (d) => { if (live) { const got = landLookupPage(d); setFound({ q: query, rows: got ? got.rows.slice(0, SUGGEST_MAX) : 'failed' }); } },
            () => { if (live) setFound({ q: query, rows: 'failed' }); },
        );
        return () => { live = false; };
    }, [searching, query]);
    // The list answers the words it was read for; a new answer starts with nothing chosen.
    const rows = searching && found?.q === query && Array.isArray(found.rows) ? found.rows : NONE;
    const [rowsFor, setRowsFor] = useState(rows);
    if (rowsFor !== rows) { setRowsFor(rows); setActive(-1); }
    const shown = rows.length > 0;
    const optionId = (i: number) => `${listId}-opt-${i}`;

    const choose = (row: IntelIndexRow) => {
        onChange(row.handle);
        setOpen(false);
        onSubmit(row.handle);
    };
    const onKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
        if (e.key === 'Escape') {
            if (shown) e.preventDefault();
            setOpen(false);
            return;
        }
        if (!shown) return;
        if (e.key === 'ArrowDown') { e.preventDefault(); setActive((i) => Math.min(i + 1, rows.length - 1)); }
        else if (e.key === 'ArrowUp') { e.preventDefault(); setActive((i) => Math.max(i - 1, 0)); }
        else if (e.key === 'Enter' && active >= 0 && rows[active]) { e.preventDefault(); choose(rows[active]); }
    };

    return (
        <form
            onSubmit={(e) => { e.preventDefault(); setOpen(false); if (typed) onSubmit(typed); }}
            className={cx('flex items-start gap-2', className)}
            role="search"
            aria-label="Look up a handle"
            data-testid={testId}
        >
            <div className="relative min-w-0 flex-1">
                {leadingIcon && <i className="fa-solid fa-magnifying-glass pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[11px] text-accent" aria-hidden="true" />}
                <TextInput
                    type="text"
                    inputMode="search"
                    autoComplete="off"
                    spellCheck={false}
                    role="combobox"
                    aria-label={label}
                    aria-expanded={shown}
                    aria-controls={shown ? listId : undefined}
                    aria-autocomplete="list"
                    aria-activedescendant={shown && active >= 0 ? optionId(active) : undefined}
                    value={value}
                    placeholder={placeholder}
                    onChange={(e) => { onChange(e.target.value); setOpen(true); }}
                    onKeyDown={onKeyDown}
                    onBlur={() => setOpen(false)}
                    className={cx('w-full font-mono', leadingIcon && 'pl-9', inputClassName)}
                />
                {shown && (
                    <ul
                        id={listId}
                        role="listbox"
                        aria-label="On file"
                        className="absolute inset-x-0 top-full z-30 mt-1 overflow-hidden rounded-lg border border-line-strong bg-panel py-1 shadow-[0_18px_40px_-18px_rgb(0_0_0/calc(0.8*var(--sf-drop-scale)))] motion-safe:animate-rise"
                        data-testid="handle-suggestions"
                    >
                        {rows.map((r, i) => (
                            <li
                                key={r.id}
                                id={optionId(i)}
                                role="option"
                                aria-selected={i === active}
                                // Keep the field's focus: the choice lands as the click, never as a blur that closed the list first.
                                onMouseDown={(e) => e.preventDefault()}
                                onMouseEnter={() => setActive(i)}
                                onClick={() => choose(r)}
                                className={cx('flex min-h-11 cursor-pointer items-center gap-2.5 px-3 py-2 md:min-h-0', i === active ? 'bg-panel-2' : 'hover:bg-panel-2')}
                                data-handle={r.handle}
                            >
                                <i className={cx('fa-solid w-3 flex-none text-center text-[11px] text-faint', r.kind === 'org' ? 'fa-building' : 'fa-user')} aria-hidden="true" />
                                <span className="min-w-0 flex-1 truncate font-mono text-[12.5px] font-semibold text-ink">{r.handle}</span>
                                <StandingMark standing={r.word} size="sm" className="flex-none" />
                            </li>
                        ))}
                    </ul>
                )}
            </div>
            {button}
        </form>
    );
}
