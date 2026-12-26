import React, { ReactNode } from 'react';
import { cx } from './cx';
import { STANDING_HUE, isStandingKey, railMeasure, railWhen, type RailPart } from './intelMeasure';
import type { FormatPrefs } from '../../../../lib/time';

/**
 * Two uses, one part:
 *   - `window`: a bulletin's window, one segment from when it was raised to when it goes dark. What has run is filled.
 *     Its word follows the clock, whatever the caller named the segment: "Starts" before it opens, the caller's word
 *     ("Live") while it runs, "Went dark" once it has ended, when the whole rail mutes to neutral.
 *   - `decay`: a threat assessment's path down the words as nothing new is filed (Hostile, then Caution, then Watch),
 *     one segment per word, each ending on its date, each in its own word's hue (a segment keyed by a threat word and
 *     given no tone wears that word's, STANDING_HUE); a segment already past mutes and says when it ended. Hostile,
 *     Caution and Watch are three warm hues side by side, so a decay path's tracks (what is still to come) are drawn
 *     stronger than a window's (stronger again on the light ground), and the steps read apart before they run.
 * A track still to come is never the ended fill: line-strong is a segment that has run out, alone; a grey segment ahead
 * (neutral, or Unknown's dim) sits on its own grey's tint, and its word wears that grey, not the ended words' mute.
 * Each segment says its word and when ("until 23 Sep"; within a day of now the 24-hour time, "until 14:41"; the year only
 * when it is not this year), in the reader's zone, so the rail is read in words as well as length; now is marked where it
 * falls. The words wrap under a narrow rail rather than being cut. The bar itself is decoration (the group is named by
 * the caller's sentence, `label`, and the segments are a list), so colour never carries the meaning alone.
 *
 * The one scan (1m): a running bulletin's window carries a slow scan line when the caller asks (`live`), only while now
 * is inside it. It folds under reduced motion, the device setting and the in-app setting alike (the global rule in
 * index.css), and is invisible at rest, so nothing is left drawn when it folds.
 */
export type WindowTone = 'risk' | 'caution' | 'warn' | 'info' | 'ok' | 'neutral' | 'dim';

export interface WindowRailSegment {
    key: string;
    /** The segment's word ("Hostile", "Live"). */
    label: string;
    /** ISO instant it ends at; it starts where the one before it ended (the first at `startsAt`). */
    endsAt: string;
    /** The segment's hue. Absent: a threat word's own on a decay rail (keyed hostile, caution, watch ...), else neutral. */
    tone?: WindowTone;
}

export interface WindowRailProps extends Omit<React.HTMLAttributes<HTMLDivElement>, 'children' | 'role' | 'title'> {
    variant?: 'window' | 'decay';
    /** ISO instant the rail starts at. */
    startsAt: string;
    segments: readonly WindowRailSegment[];
    /** The caller's clock, ms (a ticking page passes its tick). */
    now: number;
    /** The sentence the rail is ("Goes dark in 2h 14m, at 21:40"). Required: the bar is a picture of it. */
    label: string;
    /** A caption over the rail's left ("Bulletin window", "Freshness"). */
    caption?: ReactNode;
    /** The figure over the rail's right ("2h 14m left", "9 days left"), in the current segment's hue. */
    remaining?: ReactNode;
    /** A running bulletin: the one scan line, while now is inside the window. */
    live?: boolean;
    prefs?: FormatPrefs;
    className?: string;
}

const FILL: Record<WindowTone, string> = { risk: 'bg-risk', caution: 'bg-caution', warn: 'bg-warn', info: 'bg-info', ok: 'bg-ok', neutral: 'bg-mute', dim: 'bg-dim' };
/**
 * What is still to come, per variant: a window's one segment quiet, a decay path's steps strong enough to tell apart. A
 * decay path's hued track is the step-track token (styles/surfaces.css): 35% on dark, 50% on light, where the warm hues at
 * 35% over the near-white well sit closer than the dark ground holds them (tests/lightKitMeasures.test.ts).
 */
const TRACK: Record<'window' | 'decay', Record<WindowTone, string>> = {
    window: { risk: 'bg-risk/20', caution: 'bg-caution/20', warn: 'bg-warn/20', info: 'bg-info/20', ok: 'bg-ok/20', neutral: 'bg-mute/50', dim: 'bg-dim/50' },
    decay: {
        risk: 'bg-risk/(--sf-step-track)', caution: 'bg-caution/(--sf-step-track)', warn: 'bg-warn/(--sf-step-track)',
        info: 'bg-info/(--sf-step-track)', ok: 'bg-ok/(--sf-step-track)', neutral: 'bg-mute/50', dim: 'bg-dim/50',
    },
};
const TEXT: Record<WindowTone, string> = { risk: 'text-risk', caution: 'text-caution', warn: 'text-warn', info: 'text-info', ok: 'text-ok', neutral: 'text-mute', dim: 'text-dim' };

/** Where a segment stands against now: already run, running, or still to come. */
type Phase = 'past' | 'now' | 'ahead';
const phaseOf = (p: RailPart, now: number): Phase => (now >= p.to ? 'past' : now < p.from ? 'ahead' : 'now');

export default function WindowRail({
    variant = 'window', startsAt, segments, now, label, caption, remaining, live = false, prefs, className = '', ...rest
}: WindowRailProps) {
    const m = railMeasure(startsAt, segments, now);
    const byKey = new Map(segments.map((s) => [s.key, s]));
    const tz = prefs?.timezone ?? undefined;
    // A window that has ended mutes whole; a decay segment already past mutes on its own.
    const mutedOf = (p: RailPart): boolean => (variant === 'window' ? m.state === 'over' : phaseOf(p, now) === 'past');
    const toneOf = (p: RailPart): WindowTone => {
        if (mutedOf(p)) return 'neutral';
        const given = byKey.get(p.key)?.tone;
        if (given) return given;
        return variant === 'decay' && isStandingKey(p.key) ? STANDING_HUE[p.key] : 'neutral';
    };
    const lastPart = m.parts[m.parts.length - 1];
    const currentPart = m.parts.find((p) => p.key === m.current) ?? lastPart;
    const currentTone: WindowTone = currentPart ? toneOf(currentPart) : 'neutral';
    const scanning = live && m.state === 'running';
    // The words a segment says, by where it stands against now.
    const wordsOf = (p: RailPart): { word: string; lead: string; when: string; at: number } => {
        const name = byKey.get(p.key)?.label ?? '';
        if (variant === 'window') {
            if (m.state === 'before') return { word: 'Starts', lead: '', when: railWhen(p.from, now, tz), at: p.from };
            if (m.state === 'over') return { word: 'Went dark', lead: 'ended ', when: railWhen(p.to, now, tz), at: p.to };
            return { word: name, lead: 'until ', when: railWhen(p.to, now, tz), at: p.to };
        }
        return phaseOf(p, now) === 'past'
            ? { word: name, lead: 'ended ', when: railWhen(p.to, now, tz), at: p.to }
            : { word: name, lead: 'until ', when: railWhen(p.to, now, tz), at: p.to };
    };
    return (
        <div
            {...rest}
            role="group"
            aria-label={label}
            data-window-rail={variant}
            data-state={m.state}
            className={cx('min-w-0', className)}
        >
            {(caption != null || remaining != null) && (
                <div className="mb-2 flex min-w-0 items-baseline justify-between gap-3">
                    {caption != null ? <span className="min-w-0 truncate font-mono text-[10px] uppercase tracking-[0.12em] text-faint">{caption}</span> : <span />}
                    {remaining != null && (
                        <span data-rail-remaining="" className={cx('shrink-0 font-mono text-[11px] font-semibold uppercase tabular-nums tracking-[0.1em]', TEXT[currentTone])}>{remaining}</span>
                    )}
                </div>
            )}
            <div className="relative" aria-hidden="true">
                <div className="flex h-2 gap-[2px] overflow-hidden rounded-full bg-well">
                    {m.parts.map((p) => {
                        const tone = toneOf(p);
                        // A span that has run out sits back: a dim bar, never a bright one.
                        const muted = mutedOf(p);
                        return (
                            <span key={p.key} data-rail-part={p.key} data-rail-tone={tone} data-rail-muted={muted ? '' : undefined} className={cx('relative h-full overflow-hidden', muted ? 'bg-line' : TRACK[variant][tone])} style={{ width: `${p.widthPct}%` }}>
                                <span data-rail-run="" className={cx('absolute inset-y-0 left-0', muted ? 'bg-line-strong' : FILL[tone])} style={{ width: `${p.runPct}%` }} />
                            </span>
                        );
                    })}
                </div>
                {scanning && (
                    <span className="pointer-events-none absolute inset-0 overflow-hidden rounded-full text-ink">
                        <span data-rail-scan="" className="sf-window-scan absolute inset-0" />
                    </span>
                )}
                {m.nowPct !== null && (
                    <span data-rail-now="" className="absolute -bottom-1 -top-1 w-[2px] rounded-full bg-ink ring-1 ring-panel" style={{ left: `calc(${m.nowPct}% - 1px)` }} />
                )}
            </div>
            {/* Each label grows with its segment's share and never shrinks below its words: under a narrow rail they wrap. */}
            <ol className="mt-2 flex min-w-0 flex-wrap gap-x-3 gap-y-1.5">
                {m.parts.map((p) => {
                    const words = wordsOf(p);
                    const tone = toneOf(p);
                    return (
                        <li key={p.key} data-rail-label={p.key} className="min-w-0" style={{ flexGrow: Math.max(p.widthPct, 1), flexBasis: 0, minWidth: 'max-content' }}>
                            <span className={cx('block font-mono text-[10px] font-semibold uppercase tracking-[0.1em]', TEXT[tone])}>{words.word}</span>
                            <span className="block text-[11px] text-mute tabular-nums">
                                {words.lead}
                                <time dateTime={new Date(words.at).toISOString()}>{words.when}</time>
                            </span>
                        </li>
                    );
                })}
            </ol>
        </div>
    );
}
