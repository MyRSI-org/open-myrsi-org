import React, { useEffect, useState } from 'react';
import ActionButton from './ActionButton';
import MonoLabel from './MonoLabel';
import StatusChip from './StatusChip';
import { cx } from './cx';
import { formatUserDate, formatUserDateTime, formatUserTime, type FormatPrefs } from '../../../../lib/time';

/**
 * There is no fourth. "Off" is not a lease state, it is the absence of one — a decision
 * somebody made — and a caller with no lease renders nothing here. Lapsed is the clock:
 * nobody decided it.
 */
export type LeaseState = 'live' | 'lapsing' | 'lapsed';

/** An instant as the app carries them: ISO string (storage), epoch ms (clocks), or a Date. */
export type LeaseInstant = string | number | Date;

/** A lease always names who set it. */
export interface LeaseSetBy {
    /** The actor's name. "you" is allowed and reads as YOU SET THIS, the same as `self`. */
    name: string;
    /** When they set it. */
    at: LeaseInstant;
    /** The viewer set it themselves. */
    self?: boolean;
}

/**
 * The lease. There is deliberately NO `active` / `on` / `enabled` boolean here and no way
 * to render one: the shape is `endsAt` + `setBy`, and the state is READ from the clock
 * (`leaseState`). A caller that only has a boolean does not have a lease and must not use
 * this component. `role` and `aria-live` are fixed (a polite status), and `children` is
 * closed so nothing foreign can be written into the sentence.
 */
export interface LeaseProps extends Omit<React.HTMLAttributes<HTMLDivElement>, 'role' | 'aria-live' | 'children'> {
    /** What the lease is for: "On duty", "Quartermaster", "TAC-1". */
    what: string;
    /** When it ends — the lease, not a flag. */
    endsAt: LeaseInstant;
    setBy: LeaseSetBy;
    /** What holding it grants: "Grants qm:issue until 14 Nov". */
    grants?: string;
    /** What it means while it holds: "Dispatch can assign you". */
    consequence?: string;
    /** How long before `endsAt` the lease reads as Expiring. Default 15 minutes. */
    lapsingWithinMs?: number;
    /** The last heartbeat. Shown once lapsed, so the reader can see when the holder was last there. */
    lastSeenAt?: LeaseInstant;
    /** Offered while live or lapsing. */
    onExtend?: () => void;
    /** Default "Extend". */
    extendLabel?: string;
    /**
     * The clear — the one thing a third party may do to a lease. Offered while live or
     * lapsing. There is no `onAssert`.
     */
    onClear?: () => void;
    /** Default "End now". */
    clearLabel?: string;
    /** Offered once lapsed. It starts a NEW lease; nothing revives the old one. */
    onRestart?: () => void;
    /** Default "Start again". */
    restartLabel?: string;
    /**
     * The clock, in epoch ms — for tests, and for a caller that already ticks. When absent
     * the component reads `Date.now()` itself and re-reads it every 30 s while mounted and
     * not lapsed. A non-finite value (`NaN`, `±Infinity`) is not an instant and is treated
     * exactly as absent: the component owns the clock.
     */
    now?: number;
    prefs?: FormatPrefs;
    className?: string;
}

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

/** A lease reads as Expiring for its last 15 minutes. */
export const DEFAULT_LAPSING_WITHIN_MS = 15 * MINUTE_MS;
/** How often a mounted, un-lapsed lease re-reads the clock when no `now` is supplied. */
export const LEASE_TICK_MS = 30_000;

/** The furthest instant a `Date` can hold (±100,000,000 days); `toISOString` throws past it. */
const MAX_EPOCH_MS = 8.64e15;

/** Whether an epoch-ms number is a real instant: finite and inside the printable Date range. */
function isInstant(ms: number): boolean {
    return Number.isFinite(ms) && Math.abs(ms) <= MAX_EPOCH_MS;
}

/**
 * Epoch ms of an instant; NaN for anything unreadable — unparseable text, an invalid Date,
 * or a number that is not an instant (`NaN`, `±Infinity`, past the Date range). One
 * normalisation so every reader below agrees on what "unreadable" is, and so nothing
 * downstream can reach `toISOString` with a value it throws on.
 */
function toEpochMs(value: LeaseInstant): number {
    const ms = value instanceof Date ? value.getTime() : typeof value === 'number' ? value : Date.parse(value);
    return isInstant(ms) ? ms : Number.NaN;
}

/**
 * The clock to read against. A non-finite `now` is not a time to read a lease at — and NaN
 * compares false to everything, which would read every lease as live — so it falls back to
 * the wall clock. The component does the same, so the pure read and the rendering agree.
 */
function readNow(now: number): number {
    return isInstant(now) ? now : Date.now();
}

/**
 * `lapsing` for the last `lapsingWithinMs` before that (inclusive at the boundary — with 15
 * min left it is already Expiring). An unreadable `endsAt` reads as lapsed: a lease whose
 * end cannot be read cannot be claimed to be running. A non-finite `now` reads against the
 * wall clock (see `readNow`).
 */
// eslint-disable-next-line react-refresh/only-export-components -- the read is the component's contract with its callers (the sweep, the duty board); it lives beside the rendering so the two can never disagree.
export function leaseState(endsAt: LeaseInstant, now: number, lapsingWithinMs: number): LeaseState {
    const end = toEpochMs(endsAt);
    if (Number.isNaN(end)) return 'lapsed';
    const remaining = end - readNow(now);
    if (remaining <= 0) return 'lapsed';
    if (remaining <= lapsingWithinMs) return 'lapsing';
    return 'live';
}

/** `—` once lapsed and for an unreadable end (never `Infinityd`). */
// eslint-disable-next-line react-refresh/only-export-components -- same reason as leaseState: one clock, one wording, next to the component that prints it.
export function leaseRemaining(endsAt: LeaseInstant, now: number): string {
    const end = toEpochMs(endsAt);
    if (Number.isNaN(end)) return '·';
    const remaining = end - readNow(now);
    if (remaining <= 0) return '·';
    if (remaining < MINUTE_MS) return '<1m';
    if (remaining < HOUR_MS) return `${Math.floor(remaining / MINUTE_MS)}m`;
    if (remaining < DAY_MS) {
        const hours = Math.floor(remaining / HOUR_MS);
        const minutes = Math.floor((remaining % HOUR_MS) / MINUTE_MS);
        return minutes === 0 ? `${hours}h` : `${hours}h ${minutes}m`;
    }
    return `${Math.floor(remaining / DAY_MS)}d`;
}

/**
 * The time alone when the instant falls on the same day as `now` in the viewer's zone
 * ("21:04"), the date with it otherwise ("2026-09-16 21:04"); an "ended at 21:04" three
 * days ago would read as today. `—` for an unreadable instant.
 */
function formatWhen(value: LeaseInstant, now: number, prefs: FormatPrefs | undefined): string {
    const ms = toEpochMs(value);
    if (Number.isNaN(ms)) return '·';
    const iso = new Date(ms).toISOString();
    const nowIso = new Date(readNow(now)).toISOString();
    return formatUserDate(iso, prefs) === formatUserDate(nowIso, prefs)
        ? formatUserTime(iso, prefs)
        : formatUserDateTime(iso, prefs);
}

/**
 * The thing that expires; one object, three states, one sweep. Duty shift, voice-net
 * assignment, term of office and its grants, clearance review, federation credential, hull
 * loan — five leases, one shape.
 *
 * It never renders a bare true/false. Live: `On duty · 2h 46m left` over `YOU SET THIS AT
 * 17:28 · Dispatch can assign you`. Lapsing: the same with an Expiring chip. Lapsed: a Lapsed
 * chip then `On duty ended at 21:04` (the chip carries the word; the sentence does not repeat
 * it) over `YOU SET THIS AT 17:28 · NOT CLEARED BY ANYONE · THE CLOCK DID IT · LAST HEARTBEAT
 * 20:31`. Lapsed is not off: off is a decision someone made, lapsed is the clock — so the
 * lapsed line names the clock and names nobody as the clearer, and every state names who
 * set it.
 *
 * An UNREADABLE `endsAt` (unparseable text, an invalid Date, `NaN`, `±Infinity`) still fails
 * closed to Lapsed — nothing whose end cannot be read may claim to be running — but the line
 * is `On duty — end time unreadable` over `… · END TIME UNREADABLE`: no "ended at", no "the
 * clock did it". The app did not read an end, so it cannot say when it passed or that the
 * clock is what passed it. Who set it and the last heartbeat are facts it did read and stay
 * on the line. Start again is still offered.
 *
 * Buttons appear only with their handler, and only where they make sense: Extend and the
 * clear while live or lapsing, Start again once lapsed. An officer may clear, never assert —
 * there is no handler that turns a lapsed lease back on; `onRestart` starts a new one.
 *
 * The clock: expiry is a read, so the state is computed from `now` on every render. Without a
 * `now` prop — or with one that is not an instant — the component re-reads `Date.now()` every
 * 30 s while mounted and not lapsed (from the interval callback only — never synchronously in
 * the effect body) and stops once lapsed; a new `endsAt` restarts it with an immediate read.
 * No instant a caller passes can throw in render: an unreadable one prints `—`.
 *
 * `role="status"` with `aria-live="polite"`: the flip to Expiring or Lapsed is announced, but
 * it is information about the reader's own lease, not an alarm — nothing here interrupts.
 */
export default function Lease({
    what,
    endsAt,
    setBy,
    grants,
    consequence,
    lapsingWithinMs = DEFAULT_LAPSING_WITHIN_MS,
    lastSeenAt,
    onExtend,
    extendLabel = 'Extend',
    onClear,
    clearLabel = 'End now',
    onRestart,
    restartLabel = 'Start again',
    now: nowProp,
    prefs,
    className = '',
    ...rest
}: LeaseProps) {
    const [tick, setTick] = useState(() => Date.now());
    // A `now` that is not an instant (NaN, ±Infinity) is treated as absent — the component
    // owns the clock — rather than read against, where NaN would compare false to everything.
    const suppliedNow = nowProp !== undefined && isInstant(nowProp) ? nowProp : undefined;
    const now = suppliedNow ?? tick;
    const state = leaseState(endsAt, now, lapsingWithinMs);
    const lapsed = state === 'lapsed';
    const endsAtMs = toEpochMs(endsAt);
    const endUnreadable = Number.isNaN(endsAtMs);

    // `endsAtMs` is a dependency although the body never reads it: a new lease under the same
    // element (Start again after a lapse) must restart the clock, and the stale `tick` from
    // before the lapse would otherwise stand for up to 30 s.
    useEffect(() => {
        if (suppliedNow !== undefined || lapsed) return;
        const read = () => setTick(Date.now());
        // The first read is deferred a tick (never synchronous in the effect body) so a lease
        // replaced while this one sat lapsed does not show the old clock until the interval fires.
        const first = setTimeout(read, 0);
        const interval = setInterval(read, LEASE_TICK_MS);
        return () => {
            clearTimeout(first);
            clearInterval(interval);
        };
    }, [suppliedNow, lapsed, endsAtMs]);

    const self = setBy.self === true || setBy.name.trim().toLowerCase() === 'you';
    const setLine = `${self ? 'YOU SET THIS' : `SET BY ${setBy.name}`} AT ${formatWhen(setBy.at, now, prefs)}`;

    // Lapsed names the clock — unless the end could not be read, in which case the clock is
    // not something the app can name as the cause. The heartbeat is a fact either way.
    const detail = lapsed
        ? [
            setLine,
            endUnreadable ? 'END TIME UNREADABLE' : 'NOT CLEARED BY ANYONE · THE CLOCK DID IT',
            lastSeenAt !== undefined && `LAST HEARTBEAT ${formatWhen(lastSeenAt, now, prefs)}`,
        ]
        : [setLine, consequence, grants];
    const detailText = detail.filter((part): part is string => typeof part === 'string' && part !== '').join(' · ');

    // A control is rendered only with its handler, and only in a state where it can act.
    const showExtend = !lapsed && onExtend !== undefined;
    const showClear = !lapsed && onClear !== undefined;
    const showRestart = lapsed && onRestart !== undefined;
    const hasButtons = showExtend || showClear || showRestart;

    return (
        <div
            role="status"
            aria-live="polite"
            data-state={state}
            className={cx('flex flex-col gap-1 py-2', className)}
            {...rest}
        >
            <div className="flex flex-wrap items-center gap-2 text-[13px] text-ink font-semibold leading-[1.35]">
                {state === 'lapsing' && <StatusChip word="Expiring" size="sm" />}
                {state === 'lapsed' && <StatusChip word="Lapsed" size="sm" />}
                {/* The chip carries the word Lapsed; the sentence does not say it again. */}
                {lapsed && endUnreadable ? (
                    <span>{what} · end time unreadable</span>
                ) : lapsed ? (
                    <span>
                        {what} ended at <span className="tabular-nums">{formatWhen(endsAt, now, prefs)}</span>
                    </span>
                ) : (
                    <span>
                        {what} · <span className="tabular-nums">{leaseRemaining(endsAt, now)}</span> left
                    </span>
                )}
            </div>
            <MonoLabel size="xs" tone="faint" as="div" className="leading-[1.5]">
                {detailText}
            </MonoLabel>
            {hasButtons && (
                <div className="flex flex-wrap items-center gap-2 pt-1">
                    {showExtend && (
                        <ActionButton variant="ghost" size="sm" onClick={onExtend}>{extendLabel}</ActionButton>
                    )}
                    {showClear && (
                        <ActionButton variant="link" size="sm" onClick={onClear}>{clearLabel}</ActionButton>
                    )}
                    {showRestart && (
                        <ActionButton variant="primary" size="sm" onClick={onRestart}>{restartLabel}</ActionButton>
                    )}
                </div>
            )}
        </div>
    );
}
