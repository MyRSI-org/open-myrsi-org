import React from 'react';
import type { HydratedOperation } from '../../../../types';
import { ActionButton, MonoLabel } from '../../../shared/ui';
import { clock24 } from '../../../../lib/operations/lanes';
import SeatBoard from '../seats/SeatBoard';
import { firstNet } from '../centre/centreModel';
import { lateMinutes, logKindOf, whatYouMissed } from './runModel';
import { LineAuthor, LineWords } from './LogWho';

/**
 * Someone who opens a live operation they are not on yet (the rework: a member on the roster without a seat gets the
 * HUD, not this): how late they are, what they missed (the last three orders, broadcasts and phase moves, written
 * from the ops log), and the open seats. Taking a seat puts them on the roster and starts their seat time; I'm in
 * (the intent bar) joins without one.
 */
export default function LateJoin({ operation, timeZone, nowMs, onReadOrder }: {
    operation: HydratedOperation;
    timeZone?: string | null;
    nowMs: number;
    /** Opens PLAN: the full order, frozen at go-live. */
    onReadOrder: () => void;
}) {
    const late = lateMinutes(operation, nowMs);
    const missed = whatYouMissed(operation.log);
    const net = firstNet(operation);
    return (
        <div className="flex flex-col gap-4" data-testid="late-join">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
                <h2 className="text-[18px] @min-[40rem]:text-[20px] font-bold text-ink" data-testid="late-minutes">
                    {late === null ? 'Joining a live operation' : `Joining ${late} minute${late === 1 ? '' : 's'} late`}
                </h2>
            </div>

            <section aria-labelledby="missed" className="rounded-[13px] border border-accent-line bg-accent-soft/30 px-5 py-4" data-testid="what-you-missed">
                <MonoLabel as="h3" id="missed" size="xs" weight="bold" tone="accent" className="tracking-[0.18em]">What you missed</MonoLabel>
                {missed.length === 0 ? (
                    <p className="mt-3 text-[13px] text-ink-2">Nothing logged yet: no orders, broadcasts or phase moves.</p>
                ) : (
                    <ol className="mt-3 flex flex-col gap-2.5">
                        {missed.map((l, i) => (
                            <li key={l.id} className="flex items-start gap-3 min-w-0">
                                <span className="grid size-6 shrink-0 place-items-center rounded-md border border-line-strong bg-well font-mono text-[11px] font-bold text-ink" aria-hidden="true">{i + 1}</span>
                                <span className="min-w-0">
                                    <span className="block text-[14px] leading-snug text-ink break-words"><LineWords line={l} /></span>
                                    <span className="mt-0.5 block font-mono text-[9.5px] uppercase tracking-[0.1em] text-faint">
                                        {clock24(Date.parse(l.createdAt), timeZone)} · {logKindOf(l.entryType).word}{l.author && <> · <LineAuthor author={l.author} /></>}
                                    </span>
                                </span>
                            </li>
                        ))}
                    </ol>
                )}
                <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1">
                    <MonoLabel size="xs" tone="faint" className="tracking-[0.1em]">Written from the ops log</MonoLabel>
                    <ActionButton variant="link" size="sm" trailing={<i className="fa-solid fa-arrow-right" />} onClick={onReadOrder}>Read the full order</ActionButton>
                </div>
            </section>

            <section aria-label="Take a seat" className="flex flex-col gap-3" data-op-home="late-seats">
                <SeatBoard operation={operation} mode="live" />
                <p className="rounded-[11px] border border-line bg-panel px-4 py-3 text-[12.5px] leading-relaxed text-ink-2" data-testid="late-join-how">
                    Take an open seat to fly, or say I&apos;m in to join without one.{net ? ` The net is ${net}.` : ''}
                </p>
            </section>
        </div>
    );
}
