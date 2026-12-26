import React, { useEffect, useRef, useState } from 'react';
import Modal from './Modal';
import ActionButton from './ActionButton';
import CountedFilter from './CountedFilter';
import type { FacetMenuProps } from './FacetMenu';
import { CLEAR_ALL_CLASS, KIT_FOCUS, grouped, nounFor } from './filterKit';
import { cx } from './cx';

/**
 * The phone's filters: every facet of the bar as a group of counted pills, the same pills as the bar's quick row,
 * so a count reads the same everywhere. A pick applies at once (the bar's count and the button's "Show 6 members"
 * follow it); Clear all and Show sit in the footer. A facet with more than nine choices shows eight and "N more"
 * (the chosen one always stays in view).
 *
 * It is the kit Modal, which is a bottom sheet under 640px: the focus trap, Esc, the backdrop and the sticky footer
 * are the platform's and the Modal's. (The older shared BottomSheet is slate-coloured and has no focus trap or name.)
 */
export type SheetFacet = FacetMenuProps<string | number> & { key: string };

export interface FilterSheetProps {
    open: boolean;
    onClose: () => void;
    /** "Filter personnel". */
    title: string;
    facets: readonly SheetFacet[];
    /** Rows the filters leave now; null when not known (the button then says "Show members"). */
    shown: number | null;
    noun: string;
    nounOne?: string;
    /** Drawn while anything is set. */
    onClearAll?: () => void;
    anySet: boolean;
}

/** Past this many choices a facet shows SHEET_SHOWN of them and a "N more" button. */
const SHEET_FOLD_AT = 9;
const SHEET_SHOWN = 8;
const ANY = '__any';

function SheetGroup({ facet }: { facet: SheetFacet }) {
    const [all, setAll] = useState(false);
    const boxRef = useRef<HTMLElement>(null);
    // The More button leaves as the rest arrive; the focus goes to the first choice it revealed (its button's index:
    // Any is 0), which is not always the ninth: the chosen one may already have been in view.
    const revealRef = useRef<number | null>(null);
    useEffect(() => {
        const at = revealRef.current;
        if (!all || at === null) return;
        revealRef.current = null;
        boxRef.current?.querySelectorAll<HTMLElement>('[role="group"] button')[at]?.focus();
    }, [all]);
    const { name, options, value, onChange, anyLabel = 'Any', anyCount } = facet;
    const folds = options.length > SHEET_FOLD_AT && !all;
    let visible = folds ? options.slice(0, SHEET_SHOWN) : options;
    if (folds && value !== null && !visible.some((o) => o.value === value)) {
        const chosen = options.find((o) => o.value === value);
        if (chosen) visible = [...visible, chosen];
    }
    const more = options.length - visible.length;
    const keyOf = (v: string | number | null) => (v === null ? ANY : String(v));
    return (
        <section ref={boxRef} className="flex flex-col gap-2.5" data-sheet-facet={name.toLowerCase()}>
            <h3 className="font-mono text-[10.5px] font-bold uppercase tracking-[0.14em] text-ink-2">{name}</h3>
            <CountedFilter
                label={name}
                size="bar"
                value={keyOf(value)}
                onChange={(k) => onChange(k === ANY ? null : (options.find((o) => keyOf(o.value) === k)?.value ?? null))}
                options={[
                    { key: ANY, label: anyLabel, count: anyCount ?? null },
                    ...visible.map((o) => ({ key: keyOf(o.value), label: o.label, count: o.count ?? null })),
                ]}
            />
            {more > 0 && (
                <button
                    type="button"
                    onClick={() => {
                        const first = options.findIndex((o) => !visible.includes(o));
                        revealRef.current = first < 0 ? null : first + 1;
                        setAll(true);
                    }}
                    className={cx('self-start inline-flex items-center gap-2 rounded-full border border-dashed border-line px-3.5 min-h-11 md:min-h-[34px] font-mono text-[10px] font-bold uppercase tracking-[0.12em] text-mute hover:border-line-strong hover:text-ink transition-colors duration-150', KIT_FOCUS)}
                >
                    {`${grouped(more)} more`}
                    <i className="fa-solid fa-chevron-down text-[8px]" aria-hidden="true" />
                </button>
            )}
        </section>
    );
}

export default function FilterSheet({ open, onClose, title, facets, shown, noun, nounOne, onClearAll, anySet }: FilterSheetProps) {
    const show = shown === null ? `Show ${noun}` : `Show ${grouped(shown)} ${nounFor(shown, noun, nounOne)}`;
    return (
        <Modal
            open={open}
            onClose={onClose}
            title={title}
            size="standard"
            bodyClassName="max-sm:max-h-none"
            footer={(
                <>
                    {onClearAll && anySet && (
                        <button type="button" onClick={onClearAll} className={cx(CLEAR_ALL_CLASS, 'mr-auto')}>Clear all</button>
                    )}
                    <ActionButton variant="primary" size="md" onClick={onClose} className="max-md:min-h-11">{show}</ActionButton>
                </>
            )}
        >
            <div className="flex flex-col gap-6">
                {facets.map((f) => <SheetGroup key={f.key} facet={f} />)}
            </div>
            {/* More below: a fade pinned to the scrolling body's foot; at the end it lies over the body's own padding. */}
            <div aria-hidden="true" className="pointer-events-none sticky bottom-0 -mx-5 -mb-[18px] h-8 bg-linear-to-t from-panel to-transparent" />
        </Modal>
    );
}
