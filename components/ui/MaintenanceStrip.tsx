import React, { useEffect, useState } from 'react';
import { VoiceMark } from '../shared/ui';
import { cx } from '../shared/ui/surface/cx';
import { countdownWords, localSpan, pausedUntilWords, timeToGoWords, utcSpan, type PublicMaintenanceWindow } from '../../lib/maintenanceWindow';

// =============================================================================
// MaintenanceStrip: the window's one strip. MyRSI's voice, never the org's: the MYRSI plate, maintenance blue.
//
//   paused    SAVING PAUSED: saving stops until the close, everything still loads, the time left. Not dismissable while
//             it is true, and no button anywhere changes: a save that reaches the server is refused in words in the toast.
//   heads-up  before the pause, on the door (the in-app heads-up is the window's maintenance notice, PlatformNotice): how
//             long to go, the window in UTC and in the reader's zone, what still works. Dismissable, as the kind is.
//
// Everything here is the window's public projection (lib/maintenanceWindow.ts publicWindow) and nothing else.
// =============================================================================

export const PAUSED_WORDS = 'Everything still loads. Emergency messages and going on and off duty still work.';

export interface MaintenanceStripProps {
    window: PublicMaintenanceWindow;
    kind: 'paused' | 'heads-up';
    /** Pins the clock (tests). Omitted, the strip reads the time each second. */
    now?: number;
    /** The reader's zone (their profile's); omitted, this browser's. */
    timeZone?: string | null;
    /** Heads-up only: the strip is put away for this visit. Never drawn on the paused strip. */
    onDismiss?: () => void;
    className?: string;
}

const KICKER = 'font-mono font-bold text-[9.5px] leading-none tracking-[0.12em] uppercase';
// The ring is MyRSI's violet, the deeper literal on the light ground (the dark violet is 2.7:1 on a light panel).
const FOCUS = 'outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-platform ground-light:focus-visible:outline-platform-deep';

/** The strip's clock: pinned in tests, otherwise read each second while paused and each minute before. */
function useStripClock(pinnedNow: number | undefined, kind: MaintenanceStripProps['kind']): number {
    const [clock, setClock] = useState(() => Date.now());
    useEffect(() => {
        if (pinnedNow !== undefined) return undefined;
        const id = globalThis.setInterval(() => setClock(Date.now()), kind === 'paused' ? 1000 : 60_000);
        return () => globalThis.clearInterval(id);
    }, [pinnedNow, kind]);
    return pinnedNow ?? clock;
}

export interface MaintenanceLineProps {
    window: PublicMaintenanceWindow;
    kind: 'paused' | 'heads-up';
    now?: number;
    /** Opens the sheet that holds the whole strip (the sign-in door's notices sheet). */
    onOpen: () => void;
    className?: string;
}

/**
 * The strip folded to ONE line (the sign-in door on a phone, w6-door): MyRSI's plate, the window's title (or SAVING PAUSED)
 * and the time to go (or the time left), opening the sheet where the whole strip, and its Dismiss, is said. The same public
 * window and nothing else. No viewport variant: it sits inside the door's container.
 */
export function MaintenanceLine({ window: w, kind, now: pinnedNow, onOpen, className }: MaintenanceLineProps) {
    const nowMs = useStripClock(pinnedNow, kind);
    const paused = kind === 'paused';
    const toClose = Date.parse(w.closeAt) - nowMs;
    return (
        <button
            type="button"
            onClick={onOpen}
            aria-haspopup="dialog"
            data-maintenance-line={kind}
            className={cx('flex w-full min-h-11 items-center gap-2 border-t-2 border-b border-t-info border-b-line-2 bg-panel px-4 py-2.5 text-left cursor-pointer hover:bg-panel-2', FOCUS, className)}
        >
            <i aria-hidden="true" className={cx('fa-solid flex-none text-[13px] text-info', paused ? 'fa-pause' : 'fa-wrench')} />
            <VoiceMark voice="platform" />
            <span className="min-w-0 flex-1 truncate text-[13px] font-semibold leading-5 text-ink">{paused ? 'Saving paused' : w.title}</span>
            <span className="flex-none whitespace-nowrap font-mono text-xs font-semibold tabular-nums text-info" data-line-time="">
                {paused ? `${countdownWords(toClose)} left` : timeToGoWords(toClose)}
            </span>
            <i aria-hidden="true" className="fa-solid fa-chevron-right flex-none text-[11px] text-mute" />
        </button>
    );
}

export default function MaintenanceStrip({ window: w, kind, now: pinnedNow, timeZone, onDismiss, className }: MaintenanceStripProps) {
    const nowMs = useStripClock(pinnedNow, kind);
    const paused = kind === 'paused';
    const toClose = Date.parse(w.closeAt) - nowMs;

    return (
        <div
            role="status"
            data-maintenance-strip={kind}
            className={cx('relative overflow-hidden border-b border-l-[3px] border-line border-l-info bg-panel', className)}
        >
            <div aria-hidden="true" className="sf-tape sf-tape-info h-1" />
            <div className="max-w-7xl mx-auto flex flex-col gap-2 px-[15px] py-[11px] sm:flex-row sm:items-center sm:gap-[13px]">
                <div className="flex items-start gap-[13px] flex-1 min-w-0">
                    <i aria-hidden="true" className={cx('fa-solid text-[13px] w-[15px] mt-[3px] flex-none text-center text-info', paused ? 'fa-pause' : 'fa-wrench')} />
                    <div className="flex-1 min-w-0 break-words">
                        <div className="flex flex-wrap items-center gap-x-[9px] gap-y-1.5">
                            <VoiceMark voice="platform" />
                            <span data-kind-word="" className={cx(KICKER, 'text-info')}>{paused ? 'Saving paused' : 'Heads-up'}</span>
                            {!paused && (
                                <span data-time-to-go="" className={cx(KICKER, 'font-normal tracking-[0.06em] text-mute')}>
                                    <span aria-hidden="true">· </span>{timeToGoWords(toClose)}
                                </span>
                            )}
                        </div>
                        {paused ? (
                            <p className="mt-[6px] text-[13px] leading-[1.45] text-ink">
                                <span data-paused-until="" className="font-semibold">{pausedUntilWords(w.closeAt, nowMs)}</span>{' '}
                                <span className="text-ink-2">{PAUSED_WORDS}</span>
                            </p>
                        ) : (
                            <>
                                <div className="mt-[6px] text-[13px] font-semibold leading-[1.4] text-ink">{w.title}</div>
                                <div data-window-times="" className="mt-[3px] font-mono text-[11px] leading-[1.5] text-ink-2">
                                    {`${utcSpan(w.closeAt, w.expectedEnd, nowMs)} · ${localSpan(w.closeAt, w.expectedEnd, nowMs, timeZone)}`}
                                </div>
                                <p className="mt-[3px] text-[12.5px] leading-[1.5] text-mute">{w.stillWorks}</p>
                            </>
                        )}
                    </div>
                </div>
                {paused ? (
                    <span data-time-left="" className="pl-[28px] sm:pl-0 flex-none font-mono text-[11px] font-semibold tabular-nums text-info whitespace-nowrap">
                        {`${countdownWords(toClose)} left`}
                    </span>
                ) : onDismiss && (
                    <div className="pl-[28px] sm:pl-0 flex-none">
                        <button
                            type="button"
                            onClick={onDismiss}
                            className={cx('inline-flex items-center justify-center min-h-11 min-w-11 px-3 rounded-[7px] border border-line font-mono text-[10px] font-semibold uppercase tracking-[0.12em] text-mute hover:text-ink hover:border-line-strong cursor-pointer', FOCUS)}
                        >
                            Dismiss
                        </button>
                    </div>
                )}
            </div>
        </div>
    );
}
