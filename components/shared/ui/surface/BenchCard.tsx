import React from 'react';
import type { MemberChipData } from '../../../../types';
import { cx } from './cx';
import MemberChip from './MemberChip';
import MonoLabel from './MonoLabel';
import { drawLineWords } from './governmentMeasure';

/**
 * Who sits on a case and why they may: one card per judge (the kit MemberChip, their office and when its term ends),
 * then the checks the server ran for every judge it seated, said the same way for each and never who was set aside or
 * why, then the draw: "Drawn at random from 5 judges who can sit". The draw is a COUNT and only a count: this part
 * takes a number, so it can never be handed the eligible list.
 */
export interface BenchJudge {
    /** The seat's stable key on this bench (the caller's: who sits and since when). */
    id: string;
    /** The judge, as the read carried them; null: a former member ("A former member"). */
    person: MemberChipData | null;
    /** The judging office's name ("Judge"); null when the read names none. */
    office: string | null;
    /** When the seat's term ends, already in the reader's format ("Mar 26"); null for an open-ended seat. */
    termEnds: string | null;
}

export interface BenchCardProps {
    judges: readonly BenchJudge[];
    /** The checks the server ran for every judge it seated (lib/justiceReads.ts BENCH_CHECK_WORDS). */
    checks: readonly string[];
    /** How many judges could sit when this bench was drawn: a count, never who. Null: not known, no draw line. */
    eligibleCount: number | null;
    className?: string;
}

const seatWords = (j: BenchJudge): string => {
    const office = j.office && j.office.trim() !== '' ? j.office : 'Judge';
    return j.termEnds ? `${office} · term to ${j.termEnds}` : office;
};

export default function BenchCard({ judges, checks, eligibleCount, className = '' }: BenchCardProps) {
    const count = typeof eligibleCount === 'number' && Number.isSafeInteger(eligibleCount) && eligibleCount >= 0 ? eligibleCount : null;
    return (
        <div data-bench-card="" className={cx('flex flex-col gap-3', className)}>
            <ul className="flex flex-col gap-2" aria-label="Judges">
                {judges.map((j) => (
                    <li
                        key={j.id}
                        data-bench-judge=""
                        className="flex min-w-0 items-center gap-3 rounded-[9px] border border-accent-line bg-accent-soft px-3 py-2.5"
                    >
                        {j.person
                            ? (
                                <MemberChip
                                    person={j.person}
                                    density="row"
                                    meta={<MonoLabel size="xs" tone="accent">{seatWords(j)}</MonoLabel>}
                                    className="min-w-0 flex-1"
                                />
                            )
                            : (
                                <span className="flex min-w-0 flex-1 items-center gap-2.5">
                                    {/* The row chip's avatar slot (26 px), so every judge's name starts on one line (24s). */}
                                    <span aria-hidden="true" data-former-avatar="" className="flex size-[26px] shrink-0 items-center justify-center rounded-full bg-well text-faint">
                                        <i className="fa-solid fa-user text-[11px]" />
                                    </span>
                                    <span className="flex min-w-0 flex-col gap-1">
                                        <span className="text-[13px] font-semibold text-mute">A former member</span>
                                        <MonoLabel size="xs" tone="accent">{seatWords(j)}</MonoLabel>
                                    </span>
                                </span>
                            )}
                    </li>
                ))}
            </ul>
            {checks.length > 0 && (
                <ul className="flex flex-col gap-1.5" aria-label="Checks for every judge" data-bench-checks="">
                    {checks.map((c) => (
                        <li key={c} className="flex items-start gap-2.5">
                            <i className="fa-solid fa-check mt-[3px] w-3 text-[9px] text-ok" aria-hidden="true" />
                            <span className="min-w-0 flex-1 text-[12px] leading-[1.4] text-mute">{c}</span>
                        </li>
                    ))}
                </ul>
            )}
            {count !== null && (
                <p data-bench-draw="" data-eligible-count={count} className="flex items-center gap-2 text-[12px] leading-[1.45] text-mute">
                    <i className="fa-solid fa-shuffle text-[10px] text-faint" aria-hidden="true" />
                    {drawLineWords(count)}
                </p>
            )}
        </div>
    );
}
