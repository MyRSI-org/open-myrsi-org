import React, { ReactNode, useId } from 'react';
import { cx } from './cx';
import ActionButton from './ActionButton';
import Tally, { type TallyItem } from './Tally';

/**
 * One of Logistics' stores on its Overview, so a newcomer sees the three stores side by side and what waits in each.
 * Its glyph (the store's own, from lib/navManifest.ts STORE_ICON, the one map), its name as the door's heading and a
 * link into the store, one line on what it holds, two or three live figures (the kit Tally in cells: a count it could
 * not read says "Unavailable", never 0) and the work waiting there as ONE button, filled only while its count is
 * above 0. A door rises in with the page's stagger and lifts under the pointer; both fold still under reduced motion
 * (the device setting and data-motion="reduce").
 *
 * The caller passes only the doors the viewer may open (hidden, never greyed) and lays them out. Its three parts (head,
 * figures, work) are the door's three rows: set `aligned` where doors stand side by side in a grid and each spans three
 * of its rows, and the parts share the row's tracks (CSS subgrid), so every door's figures and button sit level with
 * its neighbours' whatever its purpose line or labels wrap to. The button has one place on every door: under the work
 * line, at the right (full width on a phone).
 */
export interface StoreDoorAct {
    label: string;
    /** The work waiting behind it. The button is the filled primary only above 0; 0 or unknown (null) is quiet. */
    count: number | null;
    /**
     * Filled whatever the count: a member's verb that is their page's one primary (no count stands behind a verb).
     * Pass it for one door on a page at most.
     */
    primary?: boolean;
    onSelect: () => void;
    testId?: string;
}

export interface StoreDoorProps {
    /** The store's glyph, a Font Awesome fragment (STORE_ICON). */
    icon: string;
    name: string;
    /** One line on what the store holds. */
    purpose: string;
    /** Into the store (its first page). */
    onOpen: () => void;
    /** The store's address, so the name is a real link (open in a new tab, copy the link). */
    href?: string;
    /** Two or three figures; while `loading` they are shapes. */
    figures: readonly TallyItem[];
    loading?: boolean;
    /** The waiting work in words (or "Nothing waiting on you."), beside the button. */
    lines?: ReactNode;
    act?: StoreDoorAct | null;
    /** Its place in the first-paint stagger. */
    index?: number;
    /** Share the grid's row tracks with the doors beside it, from md (the caller's grid has them side by side there). */
    aligned?: boolean;
    className?: string;
    'data-testid'?: string;
}

const plainClick = (e: React.MouseEvent) => e.button === 0 && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey;

// Exported: the name's link covers the door's head (one target, one name).
export const DOOR_LINK = "rounded-sm text-ink outline-hidden after:absolute after:inset-0 after:rounded-t-[14px] after:content-[''] focus-visible:after:outline-solid focus-visible:after:outline-2 focus-visible:after:-outline-offset-2 focus-visible:after:outline-accent";

/**
 * A door's three rows on the grid's own row tracks from md (CSS subgrid): the door, and the caller's wrapper round it,
 * each span three rows of the doors' grid.
 */
export const DOOR_ROWS = 'md:grid md:grid-rows-subgrid md:row-span-3 md:gap-0';
const CELLS: Readonly<Record<number, string>> = { 1: 'grid-cols-1', 2: 'grid-cols-2', 3: 'grid-cols-3', 4: 'grid-cols-4' };

export default function StoreDoor({ icon, name, purpose, onOpen, href, figures, loading = false, lines, act, index = 0, aligned = false, className = '', ...rest }: StoreDoorProps) {
    const id = useId();
    const waits = !loading && act != null && act.count != null && act.count > 0;
    const hot = waits || act?.primary === true;
    return (
        <article
            aria-labelledby={id}
            data-store-door=""
            data-waits={waits || undefined}
            className={cx('group/door lg-panel lg-lift flex min-w-0 flex-col overflow-hidden rounded-[14px] border border-line bg-panel', aligned && DOOR_ROWS, className)}
            style={{ '--i': index } as React.CSSProperties}
            data-testid={rest['data-testid']}
        >
            <div className="relative flex items-start gap-4 bg-linear-150 from-accent-soft to-transparent to-62% px-5 pt-5 pb-4">
                <span aria-hidden="true" data-door-glyph="" className="inline-flex size-12 flex-none items-center justify-center rounded-[12px] border border-accent-line bg-accent-soft text-accent">
                    <i className={cx('fa-solid text-[19px]', icon)} />
                </span>
                <div className="min-w-0 flex-1">
                    <h2 id={id} className="m-0 text-[20px] font-bold leading-tight tracking-[-0.01em]">
                        <a
                            href={href ?? '#'}
                            className={DOOR_LINK}
                            onClick={(e) => { if (href && !plainClick(e)) return; e.preventDefault(); onOpen(); }}
                        >
                            {name}
                        </a>
                    </h2>
                    <p className="mt-1 text-[12.5px] leading-snug text-mute">{purpose}</p>
                </div>
                <i aria-hidden="true" className="fa-solid fa-arrow-right mt-1.5 flex-none text-[13px] text-faint transition-transform duration-150 group-hover/door:translate-x-0.5 group-hover/door:text-ink-2" />
            </div>
            {loading ? (
                <div aria-busy="true" aria-label={`Loading ${name}`} className={cx('grid border-t border-line-2', CELLS[figures.length] ?? CELLS[3])}>
                    {figures.map((f) => (
                        <div key={f.key} className="flex flex-col gap-2 px-4 py-3.5 md:px-5 border-l border-line-2 first:border-l-0">
                            <span aria-hidden="true" className="block h-2 w-3/4 rounded bg-well animate-pulse" />
                            <span aria-hidden="true" className="block h-4 w-1/2 rounded bg-well animate-pulse" />
                        </div>
                    ))}
                </div>
            ) : (
                <Tally items={figures} layout="cells" className="border-t border-line-2" />
            )}
            {(lines != null || act) && (
                <div className={cx('flex flex-col gap-3 border-t border-line-2 px-5 py-3.5', aligned ? 'mt-auto md:mt-0' : 'mt-auto')} data-door-work="">
                    {lines != null && <div className="min-w-0 text-[12.5px] leading-snug text-mute" data-door-lines="">{lines}</div>}
                    {act && (
                        <ActionButton
                            variant={hot ? 'primary' : 'ghost'}
                            size="sm"
                            onClick={act.onSelect}
                            className="mt-auto self-end max-md:min-h-11 max-md:w-full max-md:self-stretch"
                            data-testid={act.testId}
                        >
                            {act.label}
                        </ActionButton>
                    )}
                </div>
            )}
        </article>
    );
}
