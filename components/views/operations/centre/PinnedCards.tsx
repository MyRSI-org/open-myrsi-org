import React from 'react';
import { OperationStatus, type HydratedOperation } from '../../../../types';
import { ActionButton, MonoLabel, SeatStrip } from '../../../shared/ui';
import { cx } from '../../../shared/ui/surface/cx';
import { useNow } from '../../../../hooks/useNow';
import {
    countdownWords, dateClock, dayClock, clock24, laneOf, mySeatWords, startMsOf, type LaneClock,
} from '../../../../lib/operations/lanes';
import { CHIP, FOCUS } from './LaneRow';
import { firstNet, opCaptureMark } from './centreModel';

const pad = (n: number) => String(n).padStart(2, '0');

/** "00:42:18" — the mission clock, from the moment it went live. */
function missionClock(fromMs: number, nowMs: number): string {
    const s = Math.max(0, Math.floor((nowMs - fromMs) / 1000));
    return `${pad(Math.floor(s / 3600))}:${pad(Math.floor((s % 3600) / 60))}:${pad(s % 60)}`;
}

/**
 * "Live now · you're on it": the one live operation the viewer has a part in, pulled out of the
 * lanes and pinned. Its seat, its net, how full it is, and the way in.
 */
export function LiveNowCard({ op, onEnter }: { op: HydratedOperation; onEnter: (op: HydratedOperation) => void }) {
    // The mission clock is the only thing on the centre that ticks by the second.
    const now = useNow(1000).getTime();
    const started = op.activeStartTime ? Date.parse(op.activeStartTime) : NaN;
    const seat = mySeatWords(op.seatSummary);
    const net = firstNet(op);
    const s = op.seatSummary;
    return (
        <section
            aria-label="Live now, you're on it"
            data-testid="pinned-live"
            {...opCaptureMark(op)}
            className="relative flex flex-wrap items-center gap-x-[18px] gap-y-3 rounded-[13px] border border-ok/35 bg-linear-100 from-ok/13 to-panel to-58% px-[18px] py-4 motion-safe:animate-rise"
        >
            <span className="relative flex-none size-[38px] rounded-[11px] bg-ok/16 grid place-items-center" aria-hidden="true">
                <span className="absolute inset-0 rounded-[11px] border border-ok motion-safe:animate-pulse-live" />
                <i className="fa-solid fa-bolt text-[16px] text-ok" />
            </span>
            <div className="min-w-0 flex-1 basis-[280px]">
                <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
                    <MonoLabel size="sm" tone="ok" weight="bold">Live now · you&apos;re on it</MonoLabel>
                    {Number.isFinite(started) && (
                        <MonoLabel size="sm" tone="faint" className="tabular-nums tracking-[0.1em]">Mission clock {missionClock(started, now)}</MonoLabel>
                    )}
                </div>
                <h2 className="mt-[9px] text-[19px] font-bold leading-[1.2] text-ink line-clamp-2">{op.name}</h2>
                {/* Seats nobody could read say nothing about the viewer's seat: never "no seat" for "could not tell". */}
                {(s || net) && (
                    <p className="mt-[9px] font-mono text-[12px] leading-snug text-dim uppercase">
                        {[s ? (seat ? `Your seat: ${seat}` : 'In, no seat yet') : null, net ? `Net ${net}` : null].filter(Boolean).join(' · ')}
                    </p>
                )}
            </div>
            {/* Signature touch 05: the kit seat strip, the viewer's seat in the accent (the line above already says which). */}
            {s && s.total > 0 && (
                <SeatStrip
                    total={s.total}
                    claimed={s.claimed}
                    mine={s.mine}
                    urgent
                    mineLine={false}
                    data-testid="pinned-live-seats"
                    className="w-[240px] max-w-full flex-none"
                />
            )}
            <ActionButton variant="ok" icon={<i className="fa-solid fa-headset" />} onClick={() => onEnter(op)} className="flex-none">
                Enter live op
            </ActionButton>
        </section>
    );
}

/**
 * "Next up for you" (canvas 1a): the soonest scheduled operation the viewer has a part in. It stays
 * in its lane too; this is the commitment, pinned.
 */
export function NextUpCard({ op, clock, onOpen, onClaim }: {
    op: HydratedOperation;
    clock: LaneClock;
    onOpen: (op: HydratedOperation) => void;
    onClaim: (op: HydratedOperation) => void;
}) {
    const start = startMsOf(op);
    const lane = laneOf(op, clock);
    // As drawn (1a): the lane's word beside the name, the time under it.
    const laneWord = lane === 'tonight' ? 'Tonight' : lane === 'week' ? 'This week' : 'Later';
    const when = start === null ? null
        : lane === 'tonight' ? clock24(start, clock.timeZone)
            : lane === 'week' ? dayClock(start, clock.timeZone)
                : dateClock(start, clock.timeZone);
    const seat = mySeatWords(op.seatSummary);
    // Late as the lane row says it (LaneRow); its start passed and it has not gone live, said LATE in the risk tone.
    const late = op.status === OperationStatus.Scheduled && lane === 'tonight' && start !== null && start < clock.now;
    return (
        <section
            aria-label="Next up for you"
            data-testid="pinned-next"
            {...opCaptureMark(op)}
            className="flex flex-wrap items-center gap-x-4 gap-y-3 rounded-[13px] border border-line bg-panel px-[18px] py-[15px] motion-safe:animate-rise"
        >
            <span className="flex-none size-[34px] rounded-[10px] bg-accent-soft border border-accent-line grid place-items-center" aria-hidden="true">
                <i className="fa-regular fa-calendar-check text-[14px] text-accent" />
            </span>
            <div className="min-w-0 flex-1 basis-[240px]">
                <MonoLabel as="div" size="sm" tone="accent" weight="bold">
                    Next up for you{start !== null ? (late
                        ? <>{' · '}<span className="text-risk" data-testid="pinned-next-late">{`LATE · ${countdownWords(start, clock.now)}`}</span></>
                        : ` · ${countdownWords(start, clock.now)}`) : ''}
                </MonoLabel>
                <div className="mt-2 flex flex-wrap items-baseline gap-x-2 gap-y-1">
                    <span className="text-[15px] font-semibold leading-tight text-ink">{op.name}</span>
                    <span className="font-mono text-[11px] text-faint uppercase">{laneWord}</span>
                </div>
                {when && <div className="mt-1.5 font-mono text-[12px] leading-none text-faint uppercase" data-testid="pinned-next-when">{when}</div>}
            </div>
            <div className="flex flex-wrap items-center gap-2">
                {/* Unreadable seats offer neither: the brief is the way in. */}
                {seat ? (
                    <span className={cx(CHIP, 'text-ok border-ok/34 bg-ok/8 py-[9px] px-3')}>
                        <i className="fa-solid fa-check" aria-hidden="true" /> Your seat · {seat}
                    </span>
                ) : op.seatSummary ? (
                    // A seat is optional (the Operations rework): said plainly; the way to one is Admin & Logistics.
                    <button type="button" onClick={() => onClaim(op)} className={cx(CHIP, 'text-accent border-accent-line bg-accent-soft hover:brightness-125 py-[9px] px-3', FOCUS)}>
                        <i className="fa-solid fa-chair" aria-hidden="true" /> No seat yet · take one
                    </button>
                ) : null}
                <ActionButton variant="ghost" size="sm" onClick={() => onOpen(op)}>Read the brief</ActionButton>
            </div>
        </section>
    );
}
