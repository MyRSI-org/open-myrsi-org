import React from 'react';
import { cx } from './cx';
import { STANDING_WORDS, standingScale, type StandingThresholds } from './intelMeasure';
import { CAUTION_AT, HOSTILE_AT, WATCH_AT } from '../../../../lib/intelStanding';

/**
 * The score on its scale, as the boards draw it under a verdict: a rule from 0 with the score's mark, the four bands under it
 * in their words' hues (Unknown, Watch, Caution, Hostile, each from its threshold), and the thresholds in mono figures.
 * Read-only, and it weighs nothing: the score and the thresholds are the server's. A score that could not be read is not
 * placed (the bands alone, and the label says so), never a 0. The rule is fixed (0 to Hostile and two more), so two scales
 * compare; a score past it is pinned at the end and said in figures under it. Each label sits in its band's own cell, a row
 * like the bands, so the labels never overlap: on a narrow scale a word shortens and its figure stays.
 */
export interface StandingScaleProps {
    /** The subject's score as the reader's working read it; null when it was not read or is withheld. */
    score: number | null | undefined;
    /** The thresholds; default the server's (lib/intelStanding.ts). */
    thresholds?: StandingThresholds;
    className?: string;
}

const DEFAULT_THRESHOLDS: StandingThresholds = { watch: WATCH_AT, caution: CAUTION_AT, hostile: HOSTILE_AT };
const BAND: Record<'unknown' | 'watch' | 'caution' | 'hostile', string> = { unknown: 'bg-dim', watch: 'bg-warn', caution: 'bg-caution', hostile: 'bg-risk' };

export default function StandingScale({ score, thresholds = DEFAULT_THRESHOLDS, className }: StandingScaleProps) {
    const m = standingScale(score, thresholds);
    const placed = m.scorePct !== null && typeof score === 'number';
    const label = `${placed ? `Score ${score}` : 'Score unavailable'} on a scale where Watch starts at ${thresholds.watch}, Caution at ${thresholds.caution} and Hostile at ${thresholds.hostile}`;
    return (
        <div role="img" aria-label={label} data-standing-scale="" className={cx('flex flex-col gap-1.5', className)}>
            <div className="relative h-4">
                <div className="absolute inset-x-0 top-1.5 h-1 rounded-full bg-line-strong" />
                {placed && (
                    <>
                        <div className="absolute left-0 top-1.5 h-1 rounded-full bg-ink-2" style={{ width: `${m.scorePct}%` }} />
                        <div data-scale-score="" className="absolute top-0 -ml-px h-4 w-0.5 bg-ink" style={{ left: `${m.scorePct}%` }} />
                    </>
                )}
            </div>
            <div className="flex gap-0.5">
                {m.bands.map((b) => <span key={b.key} className={cx('h-[3px] rounded-[1px]', BAND[b.key])} style={{ width: `${b.widthPct}%` }} />)}
            </div>
            <div className="flex gap-0.5 font-mono text-[11px] leading-none text-dim">
                {m.bands.map((b) => (
                    <span key={b.key} data-scale-label="" className="flex min-w-0 gap-1" style={{ width: `${b.widthPct}%` }}>
                        <span className="shrink-0 tabular-nums">{b.from}</span>
                        <span className="truncate">{STANDING_WORDS[b.key]}</span>
                    </span>
                ))}
            </div>
            {placed && m.over && (
                <span data-scale-over="" className="self-end font-mono text-[11px] leading-none tabular-nums text-ink-2">{`Score ${score}`}</span>
            )}
        </div>
    );
}
