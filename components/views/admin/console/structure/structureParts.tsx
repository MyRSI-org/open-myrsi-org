import React from 'react';
import type { StructureReads } from '../../../../../types';
import type { ConsoleRead } from '../shell/useConsoleRead';
import { cx } from '../../../../shared/ui/surface/cx';
import ConsoleUnavailable from '../shell/ConsoleUnavailable';
import SectionHead from '../../../../shared/ui/surface/SectionHead';
import { SkeletonBar } from '../shell/ConsoleSkeleton';
import { andList, grouped, readerEffectWords, readerGroups, readerTitle, type ReaderEffect } from './structureModel';

/**
 * The Structure pages' shared pieces, drawn from kit parts and tokens: the mono section head with its rule (2b "WHAT
 * READS THIS UNIT ———— 4 things today"), a stat tile (2b's four), and the generated "what reads this" panel both
 * Units and Ranks draw. On a phone the tiles fold to a list (the container query in the panel).
 */

const EFFECT_GLYPH: Readonly<Record<ReaderEffect, string>> = { blocks: 'fa-ban', cascade: 'fa-trash-can', unlink: 'fa-link-slash' };

/**
 * What reads one object, GENERATED from the server's readers (lib/structure/readers.ts, pinned to the database's own
 * keys); so a reader this file has never heard of still shows, in its own words. A tile for each reader with something
 * pointing at the object now (or a count that could not be read: said, never hidden), the quiet rest in one line, and
 * the note that the list is generated. A read that failed is "Couldn't read this." + Try again.
 */
export function ReadersPanel({ reads, noun, label, compact = false }: {
    reads: ConsoleRead<StructureReads>;
    /** The object's noun in the effect words ("unit", "rank"). */
    noun: string;
    label: string;
    /** The rail's list form (2c) rather than 2b's two-column tiles. */
    compact?: boolean;
}) {
    const { read, retry } = reads;
    if (read.status === 'loading') {
        return (
            <section aria-label={label} className="flex flex-col gap-3">
                <SectionHead rule title={label} />
                <div role="status" aria-label="Loading" className={cx('grid gap-2.5', !compact && '@[640px]:grid-cols-2')}>
                    {[0, 1, 2, 3].map((i) => <SkeletonBar key={i} className="h-[52px] rounded-[10px]" />)}
                </div>
            </section>
        );
    }
    if (read.status === 'error') {
        return (
            <section aria-label={label} className="flex flex-col gap-2">
                <SectionHead rule title={label} />
                <ConsoleUnavailable onRetry={retry} />
            </section>
        );
    }
    const { shown, quiet, things } = readerGroups(read.data);
    const aside = things === 0 ? 'Nothing today' : `${grouped(things)} ${things === 1 ? 'thing' : 'things'} today`;
    return (
        <section aria-label={label} className="flex flex-col gap-3" data-testid="readers-panel">
            <SectionHead rule title={label} right={<span className="text-[11.5px] text-faint">{aside}</span>} />
            {shown.length > 0 && (
                <ul className={cx('grid gap-2.5', !compact && '@[640px]:grid-cols-2')}>
                    {shown.map((r) => (
                        <li
                            key={`${r.table}.${r.column}`}
                            data-reader={`${r.table}.${r.column}`}
                            data-effect={r.effect}
                            className={cx('flex min-w-0 items-start gap-3', compact ? 'py-1' : 'py-1.5 @[480px]:rounded-[10px] @[480px]:border @[480px]:border-line @[480px]:bg-panel @[480px]:px-3.5 @[480px]:py-3')}
                        >
                            <i className={cx('fa-solid mt-[3px] w-4 flex-none text-center text-[12px] text-accent', EFFECT_GLYPH[r.effect])} aria-hidden="true" />
                            <span className="min-w-0">
                                {/* The server's words are a plural noun phrase ("members holding it"): the count rides beside
                                    them, so one of anything still reads right. */}
                                <span className="flex flex-wrap items-baseline gap-x-2 text-[13px] font-semibold text-ink">
                                    <span>{readerTitle(r)}</span>
                                    {r.count !== null && <span className="font-mono text-[12px] font-medium text-ink-2 tabular-nums" data-reader-count="">{grouped(r.count)}</span>}
                                </span>
                                <span className="block mt-0.5 text-[12px] leading-[1.4] text-mute">
                                    {r.count === null ? 'Couldn’t be counted. ' : ''}{readerEffectWords(r.effect, noun)}
                                </span>
                            </span>
                        </li>
                    ))}
                </ul>
            )}
            {quiet.length > 0 && (
                <p className="text-[12px] leading-[1.5] text-faint" data-testid="readers-quiet">
                    {`Also reads a ${noun}, with nothing pointing here today: ${andList(quiet.map((r) => r.words))}.`}
                </p>
            )}
        </section>
    );
}
