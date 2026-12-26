import React from 'react';
import type { HydratedOperation } from '../../../../types';
import { Fact, MemberChip, MonoLabel } from '../../../shared/ui';
import { leaseState, DEFAULT_LAPSING_WITHIN_MS } from '../../../shared/ui/surface/Lease';
import { cx } from '../../../shared/ui/surface/cx';
import { useMembers } from '../../../../contexts/MembersContext';
import { clock24 } from '../../../../lib/operations/lanes';
import { firstNet } from '../centre/centreModel';
import { spanWords, type OpAbilities } from '../shell/shellModel';
import { isLiveStatusWord, LIVE_STATUS_CARD, LIVE_STATUS_TEXT } from './liveStatus';
import { LineAuthor } from './LogWho';
import { WikiText } from '../../wiki/reader/WikiText';
import { activePhaseOf, crewOf, formationOf, jobOf, seatOf } from './runModel';

/**
 * The member HUD, for anyone on the roster, seated or not, in two parts the Desk places: the job (one sentence, what am I meant to
 * be doing, with the ROE, the latest order and the tiles) at the top of the middle column, and the crew and the formation in the
 * first. Your seat, your status and Ready are the You bar's; what changed is the third column's.
 *
 * "Your job right now" is the member's first open task in the open phase, else that phase's description, else the
 * mission line. It is read, never ticked here: tasks are part of the order and the phase's advance completes
 * them.
 */
export function HudJob({ operation, abilities, timeZone, nowMs }: { operation: HydratedOperation; abilities: OpAbilities; timeZone?: string | null; nowMs: number }) {
    const { dutyMode, myShift } = useMembers();
    const me = abilities.meId;
    const job = jobOf(operation, me);
    const seat = seatOf(operation, me);
    const phase = activePhaseOf(operation);
    const net = firstNet(operation);
    const lastOrder = [...(operation.log ?? [])].filter((l) => l.entryType === 'ORDER').sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))[0] ?? null;

    // Shift ends.
    const shift = dutyMode !== 'off' ? myShift : null;
    const shiftState = shift ? leaseState(shift.endedAt ?? shift.endsAt, nowMs, DEFAULT_LAPSING_WITHIN_MS) : null;
    const shiftEnd = shift ? Date.parse(shift.endsAt) : NaN;

    return (
        <section aria-labelledby="your-job" className="@container shrink-0 rounded-[15px] border border-accent-line bg-linear-160 from-accent-soft/60 to-panel to-60% px-5 py-5 @min-[40rem]:px-6" data-testid="hud-job" data-op-home="hud" data-seated={seat ? '' : undefined}>
            <div className="grid gap-5 @min-[44rem]:grid-cols-[minmax(0,1fr)_240px]">
                <div className="min-w-0">
                    <MonoLabel as="h2" id="your-job" size="sm" weight="bold" tone="accent" className="tracking-[0.2em]">Your job right now</MonoLabel>
                    <p className="mt-3 text-[21px] @min-[30rem]:text-[26px] font-bold leading-[1.15] tracking-[-0.01em] text-ink text-balance break-words" data-testid="hud-job-text" data-source={job.source}>
                        {job.source === 'none' ? 'Command hasn’t written a job yet.'
                            : job.source === 'mission' ? <WikiText text={job.text} segments={operation.textLinks?.description} unavailable={operation.textLinksUnavailable} />
                                : job.text}
                    </p>
                    {/* The rules of engagement are the strip's, for everyone (direction B). */}
                </div>
                {lastOrder && (
                    <aside className="min-w-0 @min-[44rem]:border-l @min-[44rem]:border-line @min-[44rem]:pl-5" aria-label="The latest order" data-testid="hud-last-order">
                        <MonoLabel as="h3" size="xs" tone="accent" className="tracking-[0.14em]">Order from {lastOrder.author ? <LineAuthor author={lastOrder.author} /> : 'command'}</MonoLabel>
                        <p className="mt-2 text-[13.5px] leading-relaxed text-ink break-words">&ldquo;{lastOrder.logEntry}&rdquo;</p>
                        <MonoLabel as="p" size="xs" tone="faint" className="mt-2 tracking-[0.1em]">
                            Issued {clock24(Date.parse(lastOrder.createdAt), timeZone)} · {spanWords(nowMs - Date.parse(lastOrder.createdAt))} ago
                        </MonoLabel>
                    </aside>
                )}
            </div>
            <div className="mt-5 grid grid-cols-2 gap-2.5 @min-[36rem]:grid-cols-3" data-testid="hud-tiles">
                {/* Seats the detail could not read are said, never "No seat". Taking one is the You bar's. */}
                <Fact frame="quiet" className="font-semibold" label="Your seat" data-testid="tile-seat">
                    {seat ? seat.seatWords : operation.seatsUnavailable ? <span className="text-mute">Couldn’t read</span> : 'No seat'}
                </Fact>
                <Fact frame="quiet" className="font-semibold" label="Net" data-testid="tile-net">{net ?? 'None planned'}</Fact>
                <Fact frame="quiet" className="font-semibold" label="Phase" data-testid="tile-phase">{phase ? `${phase.index} of ${phase.total}` : 'Not started'}</Fact>
                <Fact frame="quiet" className="font-semibold" label="Commander" data-testid="tile-commander">
                    {operation.owner ? <MemberChip userId={operation.ownerId} person={{ id: operation.ownerId, name: operation.owner.name, avatarUrl: operation.owner.avatarUrl }} density="inline" /> : 'Unknown'}
                </Fact>
                <Fact frame="quiet" className="font-semibold" label="Element" data-testid="tile-element">{seat ? seat.element.label : operation.seatsUnavailable ? <span className="text-mute">Couldn’t read</span> : 'None'}</Fact>
                {shift && shiftState && (
                    <Fact frame={shiftState === 'live' ? 'ok' : 'warn'} className="font-semibold" label="Shift ends" data-testid="tile-shift">
                        {shiftState === 'lapsed' ? (seat ? 'Lapsed · seat held' : 'Lapsed') : Number.isFinite(shiftEnd) ? `${clock24(shiftEnd, timeZone)}${shiftState === 'lapsing' ? ' · soon' : ''}` : 'Unknown'}
                    </Fact>
                )}
            </div>
        </section>
    );
}

/**
 * Your crew and the formation at a glance, one card. `formation` off for the run staff, whose elements card says it with the
 * status to set; with neither a crew nor a formation the card is not drawn.
 */
export function HudCrew({ operation, abilities, formation: withFormation = true, className }: { operation: HydratedOperation; abilities: OpAbilities; formation?: boolean; className?: string }) {
    const crew = crewOf(operation, abilities.meId);
    const formation = withFormation ? formationOf(operation) : [];
    if (!crew && formation.length === 0) return null;
    return (
        <div className={cx('flex min-w-0 flex-col gap-5 rounded-[13px] border border-line bg-panel px-4 py-4', className)} data-testid="hud-crew-card">
            {crew && (
                <section aria-labelledby="your-crew" className="min-w-0" data-testid="hud-crew">
                    <MonoLabel as="h3" id="your-crew" size="xs" weight="bold" tone="accent" className="tracking-[0.16em]">Your crew · {crew.element.label}</MonoLabel>
                    <ul className="mt-3 flex flex-col gap-2">
                        {crew.seats.map((c) => (
                            <li key={c.key} className={cx('flex items-center gap-3 rounded-[10px] px-3 py-2.5 min-w-0', c.holder ? 'border border-line bg-ground' : 'border border-dashed border-line-strong')} data-ready={c.holder?.ready ? '' : undefined}>
                                <span className="min-w-0 flex-1">
                                    {c.holder ? (
                                        c.mine
                                            ? <span className="block text-[13px] font-semibold text-ink">You · {c.words}</span>
                                            : <span className="flex items-center gap-1.5 min-w-0"><MemberChip userId={c.holder.userId} person={{ id: c.holder.userId, name: c.holder.name, avatarUrl: c.holder.avatarUrl }} density="inline" /><span className="text-[12px] text-dim truncate">· {c.words}</span></span>
                                    ) : <span className="block text-[13px] text-mute">{c.words} · open</span>}
                                    {c.holder?.liveStatus && isLiveStatusWord(c.holder.liveStatus) && (
                                        <span className={cx('mt-0.5 block font-mono text-[9.5px] uppercase tracking-[0.1em]', LIVE_STATUS_TEXT[c.holder.liveStatus])}>{c.holder.liveStatus}</span>
                                    )}
                                </span>
                                {/* 1c's dot: ready (the word for a screen reader; nothing drawn while not ready). */}
                                {c.holder?.ready && (
                                    <span className="size-2 shrink-0 rounded-full bg-ok" title="Ready"><span className="sr-only">Ready</span></span>
                                )}
                            </li>
                        ))}
                    </ul>
                </section>
            )}

            {formation.length > 0 && (
                <section aria-labelledby="formation" data-op-home="formation" className={cx('min-w-0', crew && 'border-t border-line-2 pt-4')} data-testid="hud-formation">
                    <MonoLabel as="h3" id="formation" size="xs" weight="bold" tone="accent" className="tracking-[0.16em]">Formation at a glance</MonoLabel>
                    <ul className="mt-3 grid grid-cols-2 gap-2">
                        {formation.map((f) => (
                            <li key={f.element.id} className={cx('min-w-0 rounded-[10px] border px-3 py-2.5', f.liveStatus && isLiveStatusWord(f.liveStatus) ? LIVE_STATUS_CARD[f.liveStatus] : 'border-line bg-ground')}>
                                <span className={cx('block font-mono text-[9.5px] font-semibold uppercase tracking-[0.12em]', f.liveStatus && isLiveStatusWord(f.liveStatus) ? LIVE_STATUS_TEXT[f.liveStatus] : 'text-faint')}>
                                    {f.liveStatus ?? 'No status'}
                                </span>
                                <span className="mt-1 block truncate text-[13px] font-semibold text-ink">{f.element.label}</span>
                                <span className="mt-0.5 block font-mono text-[9.5px] uppercase tracking-[0.08em] text-dim">{f.pax} aboard · {f.ready} ready</span>
                            </li>
                        ))}
                    </ul>
                </section>
            )}
        </div>
    );
}
