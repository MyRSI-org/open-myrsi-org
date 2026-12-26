import React from 'react';
import { useFormatDate } from '../../../contexts/AuthContext';
import { useNavActions } from '../../../contexts/useNavActions';
import type { OperationSeatSummary } from '../../../types';
import { MonoLabel, SeatStrip } from '../../shared/ui';
import { cx } from '../../shared/ui/surface/cx';
import { CLASSIFIED_MARK } from '../../../lib/capture/marks';
import { isClassifiedOperation } from '../../../lib/operations/classified';
import { localHour, TONIGHT_HOURS, type Tonight, type TonightBlock } from './bridgeModel';

/**
 * Signature touch 01 — TONIGHT, the band's 8-hour ribbon: the top of the viewer's hour and eight hours on, the now line on
 * the page's clock, the operations the viewer was sent that fall in it with their seats, the viewer's own watch, and the
 * soonest vote they owe when it closes in the window. Every part is a read Home already holds (bridgeModel's
 * `tonightRibbon`); the band draws nothing here when nothing falls in the window. Blocks draw in left to right once on
 * arrival (`sf-tonight-block`); both reduce rules fold that to the blocks in place, and the now line only steps with the
 * clock, never pulses (the duty dot stays the page's one pulse).
 */

const HOUR_LINE = 100 / TONIGHT_HOURS;
/** Seat cells are drawn up to this many seats; past it the count alone says it. */
const MAX_SEAT_CELLS = 12;
const LINK = 'rounded-sm outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-line';

const iso = (t: number): string => new Date(t).toISOString();

/** A flag over the track at `at` percent: centred, or held to an edge so its words never leave the band. */
const flagPlace = (at: number): React.CSSProperties =>
    at < 8 ? { left: 0 } : at > 92 ? { right: 0 } : { left: `${at}%`, transform: 'translateX(-50%)' };

/**
 * The vote's flag beside its line, on the side with the more room (up to the window's middle it reads to the right of the
 * line, past it to the left) and capped to that room, so it never runs past the track's end and the band never clips its
 * close time: the title gives way first, the close time never.
 */
const voteFlagPlace = (at: number): React.CSSProperties =>
    at <= 50
        ? { left: `calc(${at}% + 8px)`, maxWidth: `calc(${100 - at}% - 8px)` }
        : { right: `calc(${100 - at}% + 8px)`, maxWidth: `calc(${at}% - 8px)` };

/** The block's seats as the kit strip at its smallest (signature touch 05), the viewer's own in the accent; its words are the block's name. */
function SeatCells({ seats }: { seats: OperationSeatSummary }) {
    if (seats.total < 1 || seats.total > MAX_SEAT_CELLS) return null;
    return (
        <span aria-hidden="true" data-testid="tonight-seat-cells" className="ml-auto flex flex-none max-md:hidden">
            <SeatStrip size="xs" total={seats.total} claimed={seats.claimed} mine={seats.mine} />
        </span>
    );
}

export default function TonightRibbon({ tonight, now, timezone, onVote }: { tonight: Tonight; now: number; timezone?: string | null; onVote?: () => void }) {
    const fmt = useFormatDate();
    const { viewOperationDetails, openWeek } = useNavActions();
    const { start, end, nowAt, blocks, lanes, vote } = tonight;
    const time = (t: number) => fmt.time(iso(t));
    const label = `Tonight, ${time(start)} to ${time(end)}`;
    const span = (b: TonightBlock) => (b.endsAt === null ? `from ${time(b.startsAt)}` : `${time(b.startsAt)} to ${time(b.endsAt)}`);

    return (
        <div role="group" aria-label={label} data-testid="tonight-ribbon" className="flex flex-col gap-1.5" style={{ '--lanes': lanes } as React.CSSProperties}>
            <div className="flex items-center gap-3">
                <MonoLabel size="lg" tone="accent" weight="semibold">Tonight</MonoLabel>
                <span className="flex-1" />
                <button type="button" onClick={() => openWeek('mine')} data-testid="tonight-week" className={cx('text-[12px] font-semibold leading-[18px] text-accent hover:underline max-md:min-h-11', LINK)}>
                    Your week
                </button>
            </div>

            <div className="relative h-[26px]">
                <span data-testid="tonight-now" style={flagPlace(nowAt)} className="absolute bottom-1 inline-flex h-5 items-center whitespace-nowrap rounded-full border border-line-strong bg-panel px-2 font-mono text-[11px] font-semibold text-ink">
                    {`Now ${time(now)}`}
                </span>
                {vote && (
                    <>
                        <span aria-hidden="true" className="absolute top-1.5 bottom-0 w-0.5 bg-warn" style={{ left: `${vote.at}%` }} />
                        <button
                            type="button"
                            data-testid="tonight-vote"
                            aria-label={`${vote.title}, vote closes ${time(vote.closesAt)}`}
                            onClick={onVote}
                            className={cx('absolute bottom-0.5 inline-flex items-center gap-1.5 whitespace-nowrap text-[12px] leading-[18px] text-ink-2 hover:text-ink', LINK)}
                            style={voteFlagPlace(vote.at)}
                        >
                            <i aria-hidden="true" className="fa-solid fa-landmark flex-none text-[11px] text-warn" />
                            <span data-vote-title="" className="min-w-0 max-w-[16rem] truncate max-md:hidden">{vote.title}</span>
                            <span className="min-w-0 truncate md:hidden">Vote</span>
                            <span data-vote-closes="" className="flex-none font-mono font-semibold text-warn">{`closes ${time(vote.closesAt)}`}</span>
                        </button>
                    </>
                )}
            </div>

            <div
                data-testid="tonight-track"
                className="relative h-[calc(var(--lanes)*38px+12px)] overflow-hidden rounded-lg border border-line bg-ground/85 max-md:h-[calc(var(--lanes)*48px+12px)]"
            >
                <span aria-hidden="true" data-testid="tonight-past" className="absolute inset-y-0 left-0 bg-ground/75" style={{ width: `${nowAt}%` }} />
                {Array.from({ length: TONIGHT_HOURS - 1 }, (_, i) => {
                    const at = start + (i + 1) * 3_600_000;
                    const midnight = localHour(at, timezone) === 0;
                    return <span key={i} aria-hidden="true" className={cx('absolute inset-y-0 w-px', midnight ? 'bg-line-strong' : 'bg-line-2')} style={{ left: `${(i + 1) * HOUR_LINE}%` }} />;
                })}
                {vote && <span aria-hidden="true" className="absolute inset-y-0 w-0.5 bg-warn" style={{ left: `${vote.at}%` }} />}
                {blocks.map((b, i) => {
                    const place: React.CSSProperties = { left: `calc(${b.left}% + 3px)`, width: `calc(${b.width}% - 6px)`, animationDelay: `${i * 40}ms`, '--lane': b.lane } as React.CSSProperties;
                    const box = 'sf-tonight-block absolute top-[calc(8px+var(--lane)*38px)] flex h-[34px] min-w-6 items-center gap-2 overflow-hidden rounded-md border px-2.5 text-left text-ink max-md:top-[calc(8px+var(--lane)*48px)] max-md:h-11 max-md:gap-1.5 max-md:px-2';
                    if (b.kind === 'operation' && b.operation) {
                        const op = b.operation;
                        const seats = op.seatSummary && op.seatSummary.total > 0 ? op.seatSummary : null;
                        const seatWords = seats ? `, ${seats.claimed} of ${seats.total} crewed${seats.mine ? ', your seat held' : ''}` : '';
                        return (
                            <button
                                key={b.key}
                                type="button"
                                data-testid="tonight-op"
                                // A classified operation's block is drawn as a block in a report's picture (its name never reaches it).
                                {...(isClassifiedOperation(op) ? CLASSIFIED_MARK : {})}
                                aria-label={`${op.name}, ${b.late ? 'late, ' : ''}${span(b)}${seatWords}`}
                                onClick={() => viewOperationDetails(op)}
                                style={place}
                                className={cx(box, b.late ? 'border-risk/40 bg-panel hover:border-risk' : 'border-line-strong bg-panel hover:border-accent-line', LINK)}
                            >
                                <i aria-hidden="true" className="fa-solid fa-crosshairs flex-none text-[12px] text-ink-2 max-md:hidden" />
                                {b.late && <span aria-hidden="true" data-testid="tonight-op-late" className="flex-none font-mono text-[11px] font-semibold text-risk">LATE</span>}
                                <span className="min-w-0 truncate text-[13px] font-semibold max-md:text-[12px]">{op.name}</span>
                                {seats && <SeatCells seats={seats} />}
                                {seats && <span aria-hidden="true" className={cx('flex-none font-mono text-[12px] font-semibold text-ink-2', seats.total > MAX_SEAT_CELLS && 'ml-auto', 'max-md:ml-auto')}>{`${seats.claimed}/${seats.total}`}</span>}
                            </button>
                        );
                    }
                    const cap = b.watch?.capability?.trim() || '';
                    return (
                        <button
                            key={b.key}
                            type="button"
                            data-testid="tonight-watch"
                            aria-label={`Your watch${cap ? `, ${cap}` : ''}, ${span(b)}`}
                            onClick={() => openWeek('mine')}
                            style={place}
                            className={cx(box, 'border-accent/40 bg-accent/12 hover:border-accent', LINK)}
                        >
                            <i aria-hidden="true" className="fa-solid fa-headset flex-none text-[12px] text-accent max-md:hidden" />
                            <span className="flex-none text-[13px] font-semibold max-md:text-[12px]">Your watch</span>
                            {cap && <span className="min-w-0 truncate text-[12px] text-ink-2 max-md:hidden">{cap}</span>}
                        </button>
                    );
                })}
                <span aria-hidden="true" data-testid="tonight-needle" className="absolute inset-y-0 w-0.5 bg-ink" style={{ left: `${nowAt}%` }} />
            </div>

            {/* Every hour where the labels fit side by side, every second one in less, every fourth on a phone. */}
            <div aria-hidden="true" data-testid="tonight-hours" className="@container/hours relative h-4 font-mono text-[11px] leading-4 text-mute">
                {Array.from({ length: TONIGHT_HOURS + 1 }, (_, i) => {
                    const at = start + i * 3_600_000;
                    const edge: React.CSSProperties = i === 0 ? { left: 0 } : i === TONIGHT_HOURS ? { right: 0 } : { left: `${i * HOUR_LINE}%`, transform: 'translateX(-50%)' };
                    return (
                        <span key={i} style={edge} className={cx('absolute whitespace-nowrap', i % 2 === 1 ? 'hidden @min-[44rem]/hours:inline' : i % 4 === 2 && 'hidden @min-[23rem]/hours:inline', localHour(at, timezone) === 0 && 'text-ink-2')}>
                            {time(at)}
                        </span>
                    );
                })}
            </div>
        </div>
    );
}
