import React from 'react';
import { cx } from './cx';
import { levelTone, levelWords, type LevelTone } from './logisticsMeasure';
import { markerPercent, markerReached } from './governmentMeasure';

export interface LevelBarProps extends Omit<React.HTMLAttributes<HTMLDivElement>, 'children'> {
    /** What is held now. */
    held: number;
    /** The level the org set; null is "No level", which is never short. */
    level: number | null;
    /** The unit after the figures ("SCU"); omit for a count of things. */
    unit?: string | null;
    /** Where the words go: beside the bar (a row), under it (a card), or not at all (the caller prints them). */
    words?: 'beside' | 'below' | 'none';
    /** The bar's width when the words sit beside it. */
    barClassName?: string;
    /**
     * A HARD marker on the bar, in the same units as `level` (a 35% quorum of 412 voters is 144.2). With it the bar is a
     * threshold you can see approaching: ok at or over the line, warn under it, whatever `level` would say, and the
     * words say whether the line is reached. Omitted: the bar is a level, as before.
     */
    marker?: number | null;
    /** The marker's words ("Quorum 35%"), said with whether it is reached. Default "The line". */
    markerLabel?: string;
    /**
     * A SHARE with no level to fall short of (a turnout; who has voted of who may). The accent fill, no level tone (a low
     * turnout is not a shortfall), the quorum line's 10px track, and it appears, never grows in (a result). Ignored with a
     * `marker`, which decides the tone.
     */
    share?: boolean;
    className?: string;
}

const FILL: Record<LevelTone, string> = { ok: 'bg-ok', warn: 'bg-warn', risk: 'bg-risk', neutral: 'bg-mute' };
const WORDS: Record<LevelTone, string> = { ok: 'text-ok', warn: 'text-warn', risk: 'text-risk', neutral: 'text-mute' };

/**
 * The LEVEL BAR — a bulk holding against the level the org set (1o: "1,240 of 3,000 SCU genuinely is a proportion").
 * For discrete kit under 25 units use the Comb instead: seven of twelve is a fact a bar would round. The fill grows
 * once from the left (GROW) and folds still under reduced motion; the words carry the figure, so the bar is hidden
 * from assistive tech and the element reads as one sentence.
 *
 * With a `marker` it is Government's QUORUM LINE: the marker is a 2px line standing proud of the track, so the
 * threshold reads from across the room; turnout under it is warn, at or over it ok.
 */
export default function LevelBar({
    held, level, unit, words = 'beside', barClassName = 'w-28', marker, markerLabel, share = false, className = '', ...rest
}: LevelBarProps) {
    const at = markerPercent(marker, level);
    const hasMarker = at !== null && typeof marker === 'number';
    const reached = hasMarker && markerReached(held, marker);
    const isShare = share && !hasMarker;
    const tone: LevelTone = hasMarker ? (reached ? 'ok' : 'warn') : isShare ? 'neutral' : levelTone(held, level);
    const base = levelWords(held, level, unit);
    const sentence = hasMarker ? `${base} · ${markerLabel ?? 'The line'} ${reached ? 'reached' : 'not reached'}` : base;
    const hasLevel = isShare ? level !== null && Number.isFinite(level) && level > 0 : tone !== 'neutral';
    const pct = hasLevel && level ? Math.min(100, Math.max(0, (held / level) * 100)) : 0;
    const track = (
        <span aria-hidden="true" className={cx('relative block rounded-full bg-well overflow-hidden', hasMarker || isShare ? 'h-2.5' : 'h-1.5', !hasMarker && (words === 'beside' ? barClassName : 'w-full'))}>
            {hasLevel && pct > 0 && (
                // A quorum line and a share are results: they appear, they never grow in (the level bar keeps its one grow).
                <span className={cx(!hasMarker && !isShare && 'sf-level-fill', 'absolute inset-y-0 left-0 rounded-full', isShare ? 'bg-accent' : FILL[tone])} style={{ width: `${pct}%` }} data-testid="level-fill" />
            )}
        </span>
    );
    // The quorum line is a thicker bar (10px) and its marker stands 4px proud of it on each side, outside the track's clip.
    const bar = hasMarker ? (
        <span aria-hidden="true" className={cx('relative block', words === 'beside' ? barClassName : 'w-full')}>
            {track}
            <span
                data-testid="level-marker"
                className="absolute -top-1 -bottom-1 w-[2px] -translate-x-1/2 rounded-full bg-risk"
                style={{ left: `${at}%` }}
            />
        </span>
    ) : track;
    const text = <span className={cx('font-mono text-[11.5px] font-semibold tabular-nums whitespace-nowrap', WORDS[tone])}>{sentence}</span>;
    return (
        <div
            role="group"
            aria-label={sentence}
            data-tone={isShare ? 'share' : tone}
            data-marker-reached={hasMarker ? String(reached) : undefined}
            className={cx(words === 'below' ? 'flex flex-col gap-1.5 min-w-0' : 'flex items-center gap-3 min-w-0', className)}
            {...rest}
        >
            {bar}
            {words !== 'none' && text}
        </div>
    );
}
