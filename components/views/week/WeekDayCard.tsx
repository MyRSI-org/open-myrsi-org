import React from 'react';
import MemberChip from '../../shared/ui/surface/MemberChip';
import MonoLabel from '../../shared/ui/surface/MonoLabel';
import Chip from '../../shared/ui/surface/Chip';
import ActionButton from '../../shared/ui/surface/ActionButton';
import { cx } from '../../shared/ui/surface/cx';
import type { WeekRow } from '../../../lib/week/kinds';
import type { WeekTag } from './weekModel';
import { moduleChipOf } from './weekWords';

// =============================================================================
// The day's heading and its count in words (absent while the read is not whole, a floor while a kind is partial), then its
// rows by time. A row is one link only where it opens for this viewer (Search's recordLinkOpens); else it is text. Under md
// a row is two lines (time, glyph, title, tag; then the sentence); from md one. Nothing here acts: the tag is a word, never
// a button.
// =============================================================================

export interface DrawnRow {
    key: string;
    row: WeekRow;
    time: string;
    tag: WeekTag | null;
    opens: boolean;
    /** The ids the roster carries (a person it does not carry is not drawn). */
    people: number[];
}

export interface WeekDayCardProps {
    heading: string;
    /** The count in words, or null (the heading alone). */
    count: string | null;
    rows: readonly DrawnRow[];
    onOpen: (link: string) => void;
    /** The line drawn where there are no rows: "Nothing on.", the week's own empty words, or Not known. */
    none: string | null;
    /** A band is still out: skeleton rows under the rows that came. */
    loading: boolean;
    /** The partial foot line and its places, or null. */
    foot: { words: string; places: Array<{ to: string; label: string }> } | null;
    /** My unit's line naming the kinds it does not sort by unit. */
    unitLine: string | null;
}

const PEOPLE_SHOWN = 3;

function Tag({ tag }: { tag: WeekTag }) {
    if (tag.kind === 'owed') return <Chip tone="solid" size="sm" data-week-tag="owed">{tag.word}</Chip>;
    if (tag.kind === 'tight') return <Chip tone="warn" size="sm" data-week-tag="tight">{tag.word}</Chip>;
    return <span data-week-tag="status" className="font-mono text-[10px] uppercase tracking-[0.08em] text-dim whitespace-nowrap">{tag.word}</span>;
}

function RowBody({ d }: { d: DrawnRow }) {
    const chip = moduleChipOf(d.row.kind);
    const extra = d.people.length - PEOPLE_SHOWN;
    return (
        <>
            <span className={cx('font-mono text-[12px] font-semibold tabular-nums whitespace-nowrap', d.tag?.kind === 'owed' ? 'text-accent' : 'text-ink-2')} data-week-time="">
                {d.time}
            </span>
            <span className="inline-flex items-center gap-1.5 md:rounded-[5px] md:border md:border-line md:px-2 md:py-1.5" data-week-module={d.row.kind}>
                <i aria-hidden="true" className={cx('fa-solid text-[10px]', chip.icon, chip.tone)} />
                <span className="max-md:sr-only font-mono text-[10px] uppercase tracking-[0.06em] text-ink-2 whitespace-nowrap">{chip.word}</span>
            </span>
            <span
                className="col-start-3 row-start-1 flex min-w-0 flex-col md:flex-row md:items-baseline md:gap-2"
                {...(d.row.classified ? { 'data-capture': 'classified' } : {})}
            >
                <span className="truncate text-[13px] font-semibold text-ink">{d.row.title}</span>
                {d.row.sub && <span className="truncate text-[12px] text-mute max-md:hidden">{d.row.sub}</span>}
            </span>
            <span className="col-start-4 row-start-1 flex items-center justify-end gap-2">
                {d.people.length > 0 && (
                    <span className="max-md:hidden flex items-center gap-1.5" data-week-people="">
                        {d.people.slice(0, PEOPLE_SHOWN).map((id) => <MemberChip key={id} userId={id} density="inline" link="none" peek={false} />)}
                        {extra > 0 && <span className="font-mono text-[10.5px] text-dim">+{extra}</span>}
                    </span>
                )}
                {d.tag && <Tag tag={d.tag} />}
            </span>
            {(d.row.sub || d.people.length > 0) && (
                <span className="col-span-4 row-start-2 flex min-w-0 items-center gap-2 md:hidden" {...(d.row.classified ? { 'data-capture': 'classified' } : {})}>
                    {d.row.sub && <span className="truncate text-[12px] text-mute">{d.row.sub}</span>}
                    {d.people.length > 0 && <MemberChip userId={d.people[0]} density="inline" link="none" peek={false} className="shrink-0" />}
                    {d.people.length > 1 && <span className="shrink-0 font-mono text-[10.5px] text-dim">+{d.people.length - 1}</span>}
                </span>
            )}
        </>
    );
}

const ROW = 'grid w-full grid-cols-[auto_auto_minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 px-4 py-2 text-left min-h-14 md:min-h-12 md:grid-cols-[64px_128px_minmax(0,1fr)_auto] md:py-0';

export default function WeekDayCard({ heading, count, rows, onOpen, none, loading, foot, unitLine }: WeekDayCardProps) {
    return (
        <section aria-labelledby="week-day-heading" className="overflow-hidden rounded-[11px] border border-line-strong bg-panel" data-week-day-card="">
            <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 border-b border-line-2 bg-chrome px-4 py-[11px]">
                <MonoLabel id="week-day-heading" as="h2" size="sm" tone="accent" weight="bold">{heading}</MonoLabel>
                {count !== null && <MonoLabel size="sm" tone="dim" data-week-count="">{count}</MonoLabel>}
            </div>
            {rows.length > 0 && (
                <ul className="m-0 list-none divide-y divide-line-2 p-0">
                    {rows.map((d) => (
                        <li key={d.key} data-week-row={d.row.kind} className={cx(d.tag?.kind === 'owed' && 'bg-accent-soft')}>
                            {d.opens
                                ? (
                                    <button type="button" className={cx(ROW, 'transition-colors duration-150 hover:bg-ghost outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent')} onClick={() => onOpen(d.row.link)} data-week-link="">
                                        <RowBody d={d} />
                                    </button>
                                )
                                : <div className={ROW} data-week-text=""><RowBody d={d} /></div>}
                        </li>
                    ))}
                </ul>
            )}
            {loading && (
                <div role="status" aria-label="Loading" className="flex flex-col divide-y divide-line-2" data-week-skeleton="">
                    {[0, 1, 2].slice(0, rows.length > 0 ? 1 : 3).map((i) => (
                        <div key={i} aria-hidden="true" className="flex min-h-14 items-center gap-3 px-4 md:min-h-12">
                            <span className="h-3 w-12 rounded-sm bg-well animate-pulse" />
                            <span className="h-3 w-20 rounded-sm bg-well animate-pulse" />
                            <span className={cx('h-3 rounded-sm bg-well animate-pulse', i === 1 ? 'w-1/3' : 'w-1/2')} />
                        </div>
                    ))}
                </div>
            )}
            {rows.length === 0 && !loading && none !== null && (
                <p className="m-0 px-4 py-5 text-[13px] text-mute" data-week-none="">{none}</p>
            )}
            {foot && (
                <p className="m-0 flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-line-2 px-4 py-2.5 text-[12.5px] text-mute" data-week-partial="">
                    <span>{foot.words}</span>
                    {foot.places.map((p) => (
                        <ActionButton key={p.to} variant="link" size="sm" className="max-md:min-h-11" onClick={() => onOpen(p.to)}>{p.label}</ActionButton>
                    ))}
                </p>
            )}
            {unitLine && <p className="m-0 border-t border-line-2 px-4 py-2.5 text-[12px] text-dim" data-week-unit-line="">{unitLine}</p>}
        </section>
    );
}
