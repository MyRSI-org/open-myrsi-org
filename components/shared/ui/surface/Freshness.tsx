/// <reference types="vite/client" />
// Types `import.meta.env` for the DEV-only `assertNotZero` backstop below; nothing else here
// reads Vite env.
import React, { ReactNode, useEffect, useState } from 'react';
import { cx } from './cx';
import StatusChip from './StatusChip';
import { formatUserDate, formatUserTime, FormatPrefs } from '../../../../lib/time';

/**
 * The four truths about "now". There is no fifth; a board that has a fifth has a bug.
 *
 * The fourth KEY is `unknown` (BUILD-ORDER names it so) but the WORD it renders is
 * "Unknowable". "We cannot see this net" is a fact the app is asserting, not a word it
 * failed to look up, and it gets its own registered word.
 */
export type FreshnessState = 'live' | 'as-of' | 'frozen' | 'unknown';

/**
 * A discriminated union so the TYPE is the rule. `live` and `as-of` carry a `value`;
 * `frozen` carries a `lastKnown` WITH the time it was last true and the reason it stopped;
 * `unknown` carries only the reason. Neither of the last two can be given a `value` at all,
 * so a stale or unknowable source has no slot that could ever print as a current figure —
 * let alone as 0. `at` is the instant the value was true (as-of) or last seen (frozen).
 *
 * `now` lets a board hand every cell the same clock (and a test pin it); left out, an `as-of`
 * cell reads the wall clock itself every 30 s. `prefs` are the viewer's time preferences
 * (`lib/time.ts`).
 */
export type FreshnessProps = (
    | { state: 'live'; value: ReactNode; source?: string }
    | { state: 'as-of'; value: ReactNode; at: string | number | Date; source?: string /* "polled, not streamed" */ }
    | { state: 'frozen'; lastKnown: ReactNode; at: string | number | Date; reason: string /* "The worker is down" */ }
    | { state: 'unknown'; reason: string /* "We cannot see this net" */; because?: string /* "It is on the board because a plan references it" */ }
) & {
    now?: number;
    prefs?: FormatPrefs;
    /** One line, chip and sentence side by side, for a dense row. */
    compact?: boolean;
    className?: string;
};

/**
 * Dev-only backstop for the type. `frozen` and `unknown` cannot be given a `value` in
 * TypeScript (the union above is the "never zero" rule), but a JS caller, a cast or props
 * built from data can still carry one — and rendered as the current figure it would read as
 * a live count, or as zero, when the truth is "we stopped seeing". Throws in development on
 * ANY value in those two states (zero is the case the rule names; a non-zero value there is
 * the same lie with a different digit); in production the component simply never reads it.
 *
 * `live` and `as-of` may carry a literal `0`. A live net with nobody on it is a real zero,
 * and a polled count of 0 next to the time it was polled is honest. The rule is about
 * stale, frozen and unknowable only — not about the digit.
 */
// eslint-disable-next-line react-refresh/only-export-components -- the guard is the type's runtime half; a second file would leave the union without its backstop
export function assertNotZero(state: FreshnessState, value: unknown): void {
    if (value === undefined) return;
    if (state !== 'frozen' && state !== 'unknown') return;
    if (import.meta.env.DEV) {
        throw new Error(`Freshness: a "${state}" cell cannot carry a value (got ${String(value)}). Stale, frozen and unknowable never render as zero. Pass lastKnown + at + reason, or reason alone.`);
    }
}

const toMs = (at: string | number | Date): number => (at instanceof Date ? at.getTime() : new Date(at).getTime());
const toIso = (ms: number): string | null => (Number.isNaN(ms) ? null : new Date(ms).toISOString());

/** A ReactNode's text when it has one (string or number); null for an element, which the hover sentence leaves out. */
const plain = (node: ReactNode): string | null => (typeof node === 'string' || typeof node === 'number' ? String(node) : null);

/** Strips a trailing full stop so the cell owns its own punctuation ("The worker is down." → "The worker is down"). */
const clause = (s: string): string => s.trim().replace(/[.\s]+$/, '');

/**
 * The shared `formatRelativeTime` reads `Date.now()` itself; a cell on a board takes
 * `now` from the board (one clock for every row, and a pinnable one in tests), so the
 * arithmetic lives here with the same words. Past thirty days it falls back to the
 * viewer's date format.
 */
function relativeTo(atMs: number, now: number, prefs?: FormatPrefs): string {
    if (Number.isNaN(atMs)) return '·';
    const diff = now - atMs;
    const past = diff >= 0;
    const s = Math.floor(Math.abs(diff) / 1000);
    if (s < 45) return past ? 'just now' : 'in a moment';
    const m = Math.floor(s / 60);
    if (m < 60) return past ? `${m}m ago` : `in ${m}m`;
    const h = Math.floor(m / 60);
    if (h < 24) return past ? `${h}h ago` : `in ${h}h`;
    const d = Math.floor(h / 24);
    if (d < 30) return past ? `${d}d ago` : `in ${d}d`;
    return formatUserDate(toIso(atMs), prefs);
}

/** How often a cell that was not handed `now` re-reads the wall clock for its relative form. */
const TICK_MS = 30_000;

/**
 * The cell's clock. A board that passes `now` sets one clock for every row and this hook
 * costs nothing; a cell left to itself reads the wall clock every 30 s while its relative
 * form is on screen (`as-of` is the only state that prints one), so "3m ago" cannot quietly
 * become a lie.
 *
 * The state is seeded at mount, but the mount-time value is only trusted for as long as the
 * cell has been ticking since then. Whenever ticking STARTS — the same element flips from
 * `live` to `as-of`, or the board stops handing down `now` — or `at` moves under a ticking
 * cell (a fresh poll on the same row), the clock is re-read at once through a 0 ms timer,
 * never synchronously in the effect body. Without that read the cell would print the
 * relative form against a clock that stopped at mount for up to a whole tick, and with the
 * wrong sign ("in 7m") when `at` is newer than the mount. Both timers are cleared on
 * cleanup; the setter runs only from their callbacks.
 *
 * `atMs` is a dependency although the body never reads it — same reason as `endsAtMs` in
 * `Lease`: a newer `at` under an unchanged clock reads as the future.
 */
function useCellClock(supplied: number | undefined, ticking: boolean, atMs: number | undefined): number {
    const [wall, setWall] = useState(() => Date.now());
    useEffect(() => {
        if (supplied !== undefined || !ticking) return undefined;
        const read = () => setWall(Date.now());
        const first = window.setTimeout(read, 0);
        const interval = window.setInterval(read, TICK_MS);
        return () => {
            window.clearTimeout(first);
            window.clearInterval(interval);
        };
    }, [supplied, ticking, atMs]);
    return supplied ?? wall;
}

const VALUE: Record<FreshnessState, string> = {
    // The present, in ink.
    live: 'text-ink tabular-nums',
    'as-of': 'text-ink tabular-nums',
    // Information, but not the present: one step back from ink.
    frozen: 'text-ink-2 tabular-nums',
    // No value, so no ink: the slot prints "—" in the dim tone.
    unknown: 'text-dim tabular-nums',
};

const TIME_MONO = 'font-mono text-[11px] text-ink-2 tabular-nums';

/**
 * Boards mix carriers row by row, so this renders one row's truth about "now" and nothing
 * wider: the qualifier on the first line (`Live` pulsing, `As of 20:11`, `Frozen`,
 * `Unknowable`) and the sentence on the second.
 *
 * THE ONE RULE: stale, frozen and unknowable never render as zero. A frozen count with its
 * timestamp is information ("Last known: 2 at 19:48. The worker is down — this is not
 * zero."); a zero is a lie. The props enforce it — see `FreshnessProps` — and
 * `assertNotZero` backs the type at runtime in development.
 *
 * No `role="status"` here: the cell sits in a board, and the board is what announces (a
 * polite region per cell would read every row's freshness on every tick). A `title`
 * attribute carries the same sentence for hover. The pulse is only on `live` — `StatusChip`
 * grants it only to the dot shape of an ok word, and this is the one place that asks.
 */
export default function Freshness(props: FreshnessProps) {
    const { prefs, compact = false, className = '' } = props;
    // The clock restarts on a new `at` (a number, so a Date built fresh each render is stable).
    const now = useCellClock(props.now, props.state === 'as-of', props.state === 'as-of' ? toMs(props.at) : undefined);
    // Runtime half of the type: a stray `value` on a frozen/unknown cell throws in dev. In
    // prod the switch below never reads it, so nothing stale can print as a figure.
    assertNotZero(props.state, 'value' in props ? props.value : undefined);

    let qualifier: ReactNode;
    let line: ReactNode;
    let sentence: string;

    switch (props.state) {
        case 'live': {
            const tail = `updated continuously${props.source ? ` · ${clause(props.source)}` : ''}`;
            qualifier = <StatusChip word="Live" dot live size="sm" />;
            line = (
                <>
                    <span className={VALUE.live} data-slot="value">{props.value}</span>
                    {` · ${tail}`}
                </>
            );
            sentence = `Live · ${[plain(props.value), tail].filter((p) => p !== null).join(' · ')}`;
            break;
        }
        case 'as-of': {
            const ms = toMs(props.at);
            const iso = toIso(ms);
            const time = formatUserTime(iso, prefs);
            const tail = `${relativeTo(ms, now, prefs)}${props.source ? ` · ${clause(props.source)}` : ''}`;
            qualifier = (
                <span className="inline-flex items-center gap-1.5">
                    <StatusChip word="As of" size="sm" />
                    <time dateTime={iso ?? undefined} className={TIME_MONO}>{time}</time>
                </span>
            );
            line = (
                <>
                    <span className={VALUE['as-of']} data-slot="value">{props.value}</span>
                    {` · ${tail}`}
                </>
            );
            sentence = `As of ${time} · ${[plain(props.value), tail].filter((p) => p !== null).join(' · ')}`;
            break;
        }
        case 'frozen': {
            const ms = toMs(props.at);
            const iso = toIso(ms);
            const time = formatUserTime(iso, prefs);
            const reason = clause(props.reason);
            qualifier = <StatusChip word="Frozen" size="sm" />;
            // The last-known figure is never separated from its time and its reason: the
            // three together are the information; the digit alone would be the lie.
            line = (
                <>
                    {'Last known: '}
                    <span className={VALUE.frozen} data-slot="value">{props.lastKnown}</span>
                    {' at '}
                    <time dateTime={iso ?? undefined} className="tabular-nums">{time}</time>
                    {`. ${reason}. This is not zero.`}
                </>
            );
            const known = plain(props.lastKnown);
            sentence = `Frozen · Last known: ${known === null ? '' : `${known} `}at ${time}. ${reason}. This is not zero.`;
            break;
        }
        case 'unknown': {
            const why = `${clause(props.reason)}.${props.because ? ` ${clause(props.because)}.` : ''}`;
            // "Unknowable", not "Unknown": the latter is what an unregistered status renders
            // as, and this cell must not read like one (see `FreshnessState`).
            qualifier = <StatusChip word="Unknowable" size="sm" />;
            // The value slot prints "·" so the column still lines up with the rows that
            // do have a figure.
            line = (
                <>
                    <span className={VALUE.unknown} data-slot="value" aria-label="no value">·</span>
                    {` ${why}`}
                </>
            );
            sentence = `Unknowable · ${why}`;
            break;
        }
    }

    return (
        <span
            data-freshness={props.state}
            title={sentence}
            className={cx('inline-flex', compact ? 'items-baseline gap-2' : 'flex-col gap-0.5', className)}
        >
            <span className="inline-flex items-center">{qualifier}</span>
            <span className="text-[12px] leading-snug text-mute">{line}</span>
        </span>
    );
}
