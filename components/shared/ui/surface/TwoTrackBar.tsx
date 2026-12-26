import React from 'react';
import { cx } from './cx';
import { judgedTrackWords, readTrackWords, trackShare } from './academyMeasure';

/**
 * TWO TRACKS: what the member read and what an instructor judged are two claims, so they are two bars with two labels, never
 * one. Read is the lessons the member ticked (the accent); Judged is the competencies an instructor has signed (the ok hue).
 * Both sit in a plain well: the hatch is the grid's absent learner, never a track's unjudged part. Each bar is its own share,
 * never rounded up and never forced to 100% (`trackShare`): a completed enrolment shows the lessons it ticked, and a full
 * Read bar says nothing about Judged. The words carry the meaning, verbs kept ("9 of 14 lessons ticked", "1 of 3 competencies
 * judged"); the bars are its picture. The two bars share one width (a grid: label, bar, words), so their lengths compare.
 */
export interface TrackCount {
    readonly done: number;
    readonly total: number;
}

export interface TwoTrackBarProps {
    /** Lessons ticked of the course's lessons. */
    read: TrackCount;
    /** Competencies judged of the course's competencies. */
    judged: TrackCount;
    className?: string;
}

function Track({ kind, label, words, share, done, total }: { kind: 'read' | 'judged'; label: string; words: string; share: number | null; done: number; total: number }) {
    return (
        <div className="contents" data-track={kind}>
            <span className="text-[12px] font-semibold text-ink-2">{label}</span>
            <span
                className="relative block h-2 min-w-0 overflow-hidden rounded-full bg-well"
                {...(share !== null
                    ? { role: 'meter', 'aria-label': label, 'aria-valuemin': 0, 'aria-valuemax': total, 'aria-valuenow': Math.min(done, total), 'aria-valuetext': words }
                    : { 'aria-hidden': true })}
            >
                {share !== null && share > 0 && (
                    <span
                        aria-hidden="true"
                        data-track-fill=""
                        className={cx('absolute inset-y-0 left-0 rounded-full', kind === 'read' ? 'bg-accent' : 'bg-ok')}
                        style={{ width: `${share * 100}%` }}
                    />
                )}
            </span>
            <span className="whitespace-nowrap font-mono text-[11.5px] tabular-nums text-ink-2" data-track-words="">{words}</span>
        </div>
    );
}

export default function TwoTrackBar({ read, judged, className = '' }: TwoTrackBarProps) {
    return (
        <div data-two-track="" className={cx('grid min-w-0 grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1.5', className)}>
            <Track kind="read" label="Read" words={readTrackWords(read.done, read.total)} share={trackShare(read.done, read.total)} done={read.done} total={read.total} />
            <Track kind="judged" label="Judged" words={judgedTrackWords(judged.done, judged.total)} share={trackShare(judged.done, judged.total)} done={judged.done} total={judged.total} />
        </div>
    );
}
