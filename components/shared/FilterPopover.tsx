import React, { useState, useEffect, useRef } from 'react';

/**
 * Click-outside-dismissed multi-select chip popover used by the Duty Roster
 * filter chips and the MemberPicker. Originally inlined in DutyRosterView;
 * extracted here when MemberPicker grew the same need.
 */
export interface FilterPopoverProps {
    label: string;
    icon: string;
    options: { id: number; name: string }[];
    selected: Set<number>;
    onToggle: (id: number) => void;
    onClear: () => void;
}

const FilterPopover: React.FC<FilterPopoverProps> = ({ label, icon, options, selected, onToggle, onClear }) => {
    const [open, setOpen] = useState(false);
    const ref = useRef<HTMLDivElement>(null);

    useEffect(() => {
        if (!open) return;
        const handler = (e: MouseEvent) => {
            if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
        };
        document.addEventListener('mousedown', handler);
        return () => document.removeEventListener('mousedown', handler);
    }, [open]);

    const count = selected.size;
    const summary = count === 0 ? `All ${label}s` : count === 1
        ? options.find(o => selected.has(o.id))?.name || `1 ${label}`
        : `${count} ${label}s`;

    return (
        <div ref={ref} className="relative">
            <button
                type="button"
                onClick={() => setOpen(o => !o)}
                className={`flex items-center gap-2 rounded-full border px-3 py-2 text-[12px] font-medium transition-colors outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-line ${
                    count > 0
                        ? 'border-accent-line bg-accent-soft text-accent'
                        : 'border-line bg-ghost text-mute hover:border-line-strong hover:text-ink'
                }`}
            >
                <i className={`fa-solid ${icon} text-[10px]`}></i>
                <span className="truncate max-w-[140px]">{summary}</span>
                <i className={`fa-solid fa-chevron-${open ? 'up' : 'down'} text-[8px] opacity-60`}></i>
            </button>
            {open && (
                <div className="absolute z-30 top-full left-0 mt-1 w-56 max-h-72 overflow-y-auto custom-scrollbar rounded-lg border border-line-strong bg-panel p-2 shadow-lift animate-rise">
                    {count > 0 && (
                        <button
                            type="button"
                            onClick={onClear}
                            className="w-full mb-1 rounded-sm px-2 py-1 text-left text-[12px] font-medium text-mute transition-colors hover:bg-panel-2 hover:text-ink"
                        >
                            <i className="fa-solid fa-xmark mr-1"></i>Clear all
                        </button>
                    )}
                    {options.length === 0 ? (
                        <p className="m-0 p-2 text-[12px] text-dim">No {label.toLowerCase()}s defined.</p>
                    ) : options.map(opt => (
                        <label key={opt.id} className="flex items-center gap-2 cursor-pointer rounded-sm p-1.5 text-[12.5px] text-ink-2 transition-colors hover:bg-panel-2 hover:text-ink">
                            <input
                                type="checkbox"
                                checked={selected.has(opt.id)}
                                onChange={() => onToggle(opt.id)}
                                className="size-4 rounded-sm accent-accent"
                            />
                            <span className="truncate">{opt.name}</span>
                        </label>
                    ))}
                </div>
            )}
        </div>
    );
};

export default FilterPopover;
