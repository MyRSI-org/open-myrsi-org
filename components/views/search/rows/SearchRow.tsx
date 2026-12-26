import React from 'react';
import { cx } from '../../../shared/ui/surface/cx';
import Popover from '../../../shared/ui/surface/Popover';
import { whyWords } from '../queryWords';
import { resolveStatus, type StatusTone } from '../../../../lib/statusVocabulary';
import { formatRelativeTime, type FormatPrefs } from '../../../../lib/time';
import type { SearchHit } from '../../../../lib/search/kinds';

// =============================================================================
// One result row: 66 px on one column, the module's own glyph and hue, the record's own status colour, never a search
// colour. The whole row opens the record; a row the viewer cannot open is text. On a phone: 56 px, two lines, the desk's
// third column of detail (the status or handle word) dropped whole, the date at the end of the second line, and a chevron
// on a row that opens. Every row can say why it is where it is, on demand: "Show me why" beside it opens one line.
// =============================================================================

export interface SearchRowProps {
    hit: SearchHit;
    selected: boolean;
    /** Opens the record; null: the row is text (no control that does nothing). */
    onOpen: (() => void) | null;
    prefs?: FormatPrefs;
}

/** What a kind's row hands the shell. */
export interface SearchRowBody {
    icon: string;
    iconTone: string;
    /** Replaces the glyph and the title (a chip carrying its own face: MemberChip, SubjectChip). */
    lead?: React.ReactNode;
    title?: React.ReactNode;
    line?: React.ReactNode;
    /** The right-hand word: a registered status word in its tone, or a kind word in the quiet ink. */
    tag?: { word: string; status?: boolean; mono?: boolean } | null;
    /** The date column; false draws none. */
    when?: boolean;
}

const TONE_TEXT: Readonly<Record<StatusTone, string>> = {
    ok: 'text-ok', warn: 'text-warn', risk: 'text-risk', alert: 'text-alert', info: 'text-info', neutral: 'text-mute', accent: 'text-accent',
};

/** A status word in its registered tone ("Completed" ok, "Failed" risk). */
const statusClass = (word: string): string => TONE_TEXT[resolveStatus(word).tone];

/** "Show me why" (27j): the row's place in words, one line, in the kit Popover beside the row. */
function WhyHere({ why }: { why: string }) {
    return (
        <Popover
            label="Why this row is here"
            placement="bottom-end"
            className="w-64"
            trigger={(props) => (
                <button
                    type="button"
                    {...props}
                    aria-label="Show me why"
                    data-search-why=""
                    className="flex w-9 shrink-0 items-center justify-center text-faint transition-colors duration-150 hover:text-accent outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent-line"
                >
                    <i className="fa-solid fa-circle-question text-[11px]" aria-hidden="true" />
                </button>
            )}
        >
            <p className="px-1 py-0.5 text-[12px] leading-snug text-ink" data-search-why-line="">{whyWords(why)}</p>
        </Popover>
    );
}

/** The row's second line: its own words, then the matching words of its text. */
const lineOf = (hit: SearchHit): string => [hit.sub, hit.snippet ?? ''].filter((s) => s !== '').join(' · ');

export default function SearchRow({ hit, selected, onOpen, prefs, body }: SearchRowProps & { body: SearchRowBody }) {
    const when = body.when === false || !hit.at ? '' : formatRelativeTime(hit.at, prefs);
    const line = body.line ?? lineOf(hit);
    const cells = (
        <>
            {body.lead ?? (
                <>
                    <i className={cx('fa-solid justify-self-center text-[13px]', body.icon, body.iconTone)} aria-hidden="true" />
                    <span className="min-w-0">
                        <span className="block truncate text-[12.5px] font-semibold leading-tight text-ink">{body.title ?? hit.title}</span>
                        {(line !== '' || when !== '') && (
                            <span className={cx('mt-[5px] block truncate text-[10.5px] leading-snug text-ink-2', line === '' && 'md:hidden')} data-search-row-line="">
                                {line}
                                {when !== '' && <span className="md:hidden" data-search-row-when="phone">{line !== '' ? ` · ${when}` : when}</span>}
                            </span>
                        )}
                    </span>
                </>
            )}
            <span className={cx(
                'max-md:hidden truncate font-mono text-[9px] font-bold uppercase leading-none tracking-[0.08em]',
                body.tag?.status ? statusClass(body.tag.word) : 'text-dim',
                body.tag?.mono && 'normal-case font-medium text-[10px] tracking-normal',
            )}>
                {body.tag?.word ?? ''}
            </span>
            <span className="max-md:hidden text-right font-mono text-[10px] leading-none text-dim tabular-nums" data-search-row-when="desk">{when}</span>
            {onOpen && <i className="fa-solid fa-chevron-right md:hidden justify-self-end text-[10px] text-faint" aria-hidden="true" data-search-row-chevron="" />}
        </>
    );
    const why = typeof hit.why === 'string' && hit.why.trim() !== '' ? hit.why : null;
    const shape = cx(
        'grid h-14 w-full items-center gap-[13px] px-4 text-left md:h-[66px] md:px-[18px]',
        why ? 'min-w-0 flex-1 pr-1 md:pr-1' : 'border-b border-line-2',
        'grid-cols-[28px_minmax(0,1fr)_auto] md:grid-cols-[34px_minmax(0,1fr)_148px_120px]',
        selected && 'bg-accent-soft shadow-[inset_2px_0_0_var(--color-accent)]',
    );
    const row = !onOpen ? <div className={shape} data-search-row={hit.kind} data-activatable="false">{cells}</div> : (
        <button
            type="button"
            className={cx(shape, 'cursor-pointer transition-colors duration-150 hover:bg-panel-2 outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent-line')}
            data-search-row={hit.kind}
            data-activatable="true"
            aria-current={selected ? 'true' : undefined}
            onClick={onOpen}
            // The page walks the rows with the arrow keys and opens the selected one on Enter; a focused row opens itself
            // and the page does not open it a second time.
            onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') e.stopPropagation(); }}
        >
            {cells}
        </button>
    );
    if (!why) return row;
    return (
        <div className={cx('flex items-stretch border-b border-line-2', selected && 'bg-accent-soft')} data-search-row-wrap="">
            {row}
            <WhyHere why={why} />
        </div>
    );
}
