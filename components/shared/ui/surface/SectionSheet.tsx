import React, { useCallback, useRef } from 'react';
import Modal from './Modal';
import { cx } from './cx';
import { SHAPES_MARK } from '../../../../lib/capture/marks';
import { markSheetChoice } from './moduleHeaderLayout';
import type { ModuleSection } from './ModuleHeader';

/**
 * A module's sections on a phone, as a bottom sheet (the navigation kit's `.mx-sheet`). The module's glyph and name,
 * then one row per section the viewer may open: its icon, its name, one line on what it is for, what is waiting there,
 * and a check on the one you are in. Choosing a row goes there and closes the sheet. It is the kit Modal (a native
 * `<dialog>`: the inert page, Esc, focus back to the opener), its own sheet under md, with Tab and Shift+Tab kept
 * inside it; it opens on the section you are in. A section that starts a second group (Logistics' shared pages after
 * its three stores) sits under a hairline, as on the wide row.
 */
export interface SectionSheetProps {
    open: boolean;
    onClose: () => void;
    /** The module's glyph, a Font Awesome fragment. */
    icon: string;
    title: string;
    sections: readonly ModuleSection[];
    /** The list's accessible name, the same as the header's section row ("Logistics"). */
    sectionsLabel: string;
}

const FOCUSABLE = 'a[href], button:not([disabled]), [tabindex]:not([tabindex="-1"])';

export default function SectionSheet({ open, onClose, icon, title, sections, sectionsLabel }: SectionSheetProps) {
    const currentRef = useRef<HTMLButtonElement>(null);
    const firstRef = useRef<HTMLButtonElement>(null);

    // Tab and Shift+Tab stay inside the sheet (the platform's modal dialog keeps the page inert; this keeps the cycle).
    const onKeyDown = useCallback((e: React.KeyboardEvent<HTMLDialogElement>) => {
        if (e.key !== 'Tab') return;
        const items = Array.from(e.currentTarget.querySelectorAll<HTMLElement>(FOCUSABLE));
        if (items.length === 0) return;
        const first = items[0];
        const last = items[items.length - 1];
        if (!e.shiftKey && document.activeElement === last) {
            e.preventDefault();
            first.focus();
        } else if (e.shiftKey && document.activeElement === first) {
            e.preventDefault();
            last.focus();
        }
    }, []);

    const choose = (s: ModuleSection) => {
        onClose();
        if (s.current) return;
        markSheetChoice();
        s.onSelect();
    };

    const hasCurrent = sections.some((s) => s.current);
    return (
        <Modal
            open={open}
            onClose={onClose}
            title={(
                <span className="inline-flex items-center gap-2.5">
                    <span aria-hidden="true" className="inline-flex size-7 items-center justify-center rounded-lg border border-accent-line bg-accent-soft text-accent">
                        <i className={cx('fa-solid text-[12px]', icon)} />
                    </span>
                    {title}
                </span>
            )}
            initialFocusRef={hasCurrent ? currentRef : firstRef}
            onKeyDown={onKeyDown}
            data-section-sheet=""
        >
            <nav aria-label={sectionsLabel} className="-mx-2 -my-1">
                <ul className="flex flex-col gap-1">
                    {sections.map((s, i) => {
                        const ref = s.current ? currentRef : i === 0 ? firstRef : undefined;
                        return (
                            <li key={s.key} className={cx(s.startsGroup && i > 0 && 'mt-1.5 border-t border-line-2 pt-2.5')} data-starts-group={s.startsGroup && i > 0 ? '' : undefined}>
                                <button
                                    ref={ref}
                                    type="button"
                                    onClick={() => choose(s)}
                                    aria-current={s.current ? 'page' : undefined}
                                    className={cx(
                                        'group flex w-full items-center gap-3.5 min-h-[60px] rounded-[11px] border px-3 py-2 text-left transition-colors duration-150',
                                        'outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-0 focus-visible:outline-accent-line',
                                        s.current ? 'border-accent-line bg-accent-soft' : 'border-transparent hover:bg-ghost',
                                    )}
                                >
                                    <span aria-hidden="true" className={cx('flex size-[34px] flex-none items-center justify-center rounded-[9px]', s.current ? 'border border-accent-line text-accent' : 'bg-well text-dim')}>
                                        <i className={cx('fa-solid text-[13px]', s.icon)} />
                                    </span>
                                    <span className="min-w-0 flex-1">
                                        <span className="block text-[15px] font-semibold text-ink">{s.label}</span>
                                        {s.purpose && <span className="mt-0.5 block text-[12.5px] text-mute">{s.purpose}</span>}
                                    </span>
                                    <span className="ml-auto flex flex-none items-center gap-2.5">
                                        <SectionMarks section={s} />
                                        {s.current && <i aria-hidden="true" className="fa-solid fa-check text-[13px] text-accent" />}
                                    </span>
                                </button>
                            </li>
                        );
                    })}
                </ul>
            </nav>
        </Modal>
    );
}

/**
 * What waits in a section (a count only when there is one: null or 0 draws nothing) and whether it needs fixing. A count
 * is quiet unless the work is on the viewer (`urgent`, amber; `countTone: 'risk'`, red, for something overdue), so a
 * status hue stays a state and never competes with the section you are on. A count's own word is drawn after it ("1
 * overdue"); without one a screen reader hears "waiting". A floor carries its "+". A draft not saved there is a small amber dot,
 * said as "Unsaved". A report's picture draws the count as a shape (SHAPES_MARK): some count the viewer's own, by a relation
 * (Quartermaster's overdue kit is their Q-Record, Blueprints' bench their claims), whatever screen it rides on.
 */
export function SectionMarks({ section: s }: { section: Pick<ModuleSection, 'count' | 'urgent' | 'countWord' | 'countTone' | 'countFloor' | 'fix' | 'unsaved'> }) {
    const shown = s.count != null && s.count > 0;
    const tone = s.countTone === 'risk' ? 'bg-risk/15 text-risk' : s.urgent ? 'bg-warn/15 text-warn' : 'bg-well text-ink-2 ring-1 ring-inset ring-line';
    return (
        <>
            {/* A space before the count, so a section is named "Warehouse 3 waiting", never "Warehouse3 waiting" (a flex row
                draws no space for it). */}
            {(shown || s.unsaved) && ' '}
            {s.unsaved && (
                <span data-section-unsaved="" className="inline-flex flex-none items-center">
                    <span aria-hidden="true" className="size-1.5 rounded-full bg-warn" />
                    <span className="sr-only">Unsaved</span>
                </span>
            )}
            {s.unsaved && shown && ' '}
            {shown && (
                <span {...SHAPES_MARK} data-section-count="" data-urgent={s.urgent || s.countTone === 'risk' ? '' : undefined} data-tone={s.countTone === 'risk' ? 'risk' : undefined} className={cx('inline-flex h-[18px] min-w-5 flex-none items-center justify-center gap-1 rounded-full px-1.5 font-mono text-[10.5px] font-semibold leading-none tabular-nums', tone)}>
                    {`${(s.count as number).toLocaleString('en-GB')}${s.countFloor ? '+' : ''}`}
                    {' '}
                    {s.countWord
                        ? <span data-section-count-word="" className="font-sans text-[11px] font-medium">{s.countWord}</span>
                        : <span className="sr-only">waiting</span>}
                </span>
            )}
            {s.fix && (
                <span data-section-fix="" className="inline-grid h-[18px] place-items-center rounded-[5px] border border-warn/45 px-1.5 font-mono text-[9.5px] font-semibold uppercase leading-none tracking-[0.1em] text-warn">
                    Fix
                </span>
            )}
        </>
    );
}
