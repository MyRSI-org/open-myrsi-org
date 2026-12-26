import React from 'react';
import type { HydratedOperation } from '../../../../types';
import { OperationStatus } from '../../../../types';
import { MemberAvatar, MemberPeek, SeatStrip } from '../../../shared/ui';
import { cx } from '../../../shared/ui/surface/cx';
import {
    countdownWords, jointWords, opCode, seatWords, startMsOf, whenWords, isWithheld, type LaneKey,
} from '../../../../lib/operations/lanes';
import { opCaptureMark, paintedCta, rosterFaces, seriesLeftOf, shortOpName, typeIconOf, typeLine, type CentreAnswer, type RowCta } from './centreModel';

// outline-hidden zeroes --tw-outline-style, so the ring must restore it with outline-solid.
export const FOCUS = 'outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-line';

/** The row's chip-shaped buttons and labels: mono, uppercase, tracked (the drawing's 9px chip). */
export const CHIP = 'inline-flex items-center justify-center gap-1.5 font-mono text-[9.5px] font-bold uppercase tracking-[0.1em] leading-none whitespace-nowrap rounded-[5px] border px-2 py-[7px]';

// A Font Awesome glyph sets its own `display` outside the utility layer, so a glyph that hides at a
// width is wrapped and the wrapper hides.
const Glyph = ({ icon, className }: { icon: string; className?: string }) => (
    <span className={cx('shrink-0 inline-flex', className)} aria-hidden="true"><i className={icon} /></span>
);

export interface LaneRowProps {
    op: HydratedOperation;
    lane: LaneKey;
    now: number;
    timeZone?: string | null;
    /** Another operation sharing its window (advisory). */
    overlaps?: HydratedOperation | null;
    /** Open the operation (the phase its status implies). */
    onOpen: (op: HydratedOperation) => void;
    /** The row's call to action: a stub's code, the viewer's answer (I'm in, Maybe), the way in, a debrief. */
    onCta: (op: HydratedOperation, cta: RowCta, answer?: 'in' | 'maybe') => void;
    /** The answer the viewer just gave on this row, until the read after it (paintedCta). */
    given?: CentreAnswer;
}

/**
 * One 56px row of a lane: what it is, when, how full, and the one thing the viewer can do about it.
 * The whole row opens the operation; its name is the button a keyboard reaches, and the call to
 * action is its own button. On a narrow column (the phone) it is two lines: the name and the action,
 * then the code, the time and the seats.
 */
export default function LaneRow({ op, lane, now, timeZone, overlaps, onOpen, onCta, given }: LaneRowProps) {
    if (isWithheld(op)) return <StubRow op={op} lane={lane} timeZone={timeZone} onOpen={onOpen} onCta={onCta} />;

    const cta = paintedCta(op, lane, given);
    const mine = cta.kind === 'mine';
    const start = startMsOf(op);
    const when = whenWords(op, lane, timeZone);
    const live = op.status === OperationStatus.Active;
    // Late: its start has passed and it has not gone live. Said in words on the countdown ("LATE · T+12M", as a live one says
    // LIVE) and in the risk tone, never the warn tone alone: warn is the Amber preset's own hue, so a late row read as the
    // viewer's own (the accent). The word tells them apart whatever accent the org picked.
    const late = !live && lane === 'tonight' && start !== null && start < now;
    const countdown = live
        ? (op.activeStartTime ? `LIVE · ${countdownWords(Date.parse(op.activeStartTime), now)}` : 'LIVE')
        : lane === 'tonight' && start !== null ? (late ? `LATE · ${countdownWords(start, now)}` : countdownWords(start, now)) : null;
    const seats = seatWords(op.seatSummary);
    const joint = jointWords(op);
    const faces = rosterFaces(op);
    const left = seriesLeftOf(op, lane);
    // Tonight and live rows carry the countdown, the fill bar and the faces (1a's TONIGHT); a row further
    // out is the slimmer one 1a draws for THIS WEEK — the seats in words and the row's tags.
    const near = lane === 'tonight' || lane === 'live';

    const onRowClick = (e: React.MouseEvent<HTMLDivElement>) => {
        // A button inside the row is its own affordance.
        if ((e.target as Element).closest('button, a')) return;
        onOpen(op);
    };

    return (
        <div
            data-testid="lane-row"
            data-op={op.id}
            {...opCaptureMark(op)}
            data-mine={mine ? '' : undefined}
            onClick={onRowClick}
            className={cx(
                'group/row flex items-center gap-2.5 px-4 h-14 border-b border-line-2 last:border-b-0 cursor-pointer transition-colors duration-150 has-[:focus-visible]:bg-panel-2',
                '@max-[40rem]:h-auto @max-[40rem]:py-3 @max-[40rem]:items-start',
                mine ? 'bg-accent-soft/30 hover:bg-accent-soft/60' : 'hover:bg-panel-2',
            )}
        >
            <Glyph icon={cx('fa-solid', typeIconOf(op.type), 'text-[13px]')} className={cx('w-4 justify-center @max-[40rem]:mt-[2px]', live ? 'text-ok' : 'text-mute')} />
            <div className="min-w-[150px] basis-[250px] shrink grow-0 @max-[40rem]:grow @max-[40rem]:min-w-0">
                <button
                    type="button"
                    onClick={() => onOpen(op)}
                    className={cx('block max-w-full truncate text-left text-[13px] font-semibold leading-tight text-ink rounded-sm', FOCUS)}
                >
                    {op.name}
                </button>
                <div className="mt-[7px] font-mono text-[9.5px] leading-none text-faint truncate @max-[40rem]:hidden" title={overlaps ? `Overlaps ${overlaps.name}` : undefined}>
                    {opCode(op.id)} · {typeLine(op)}
                    {/* The overlap advisory rides the row's own line, so it shows at every width (never a refusal). */}
                    {overlaps && <span className="text-warn" data-testid="row-overlap"> · Overlaps <span {...opCaptureMark(overlaps)}>{shortOpName(overlaps.name)}</span></span>}
                </div>
                {/* The phone's second line: everything the wide row spreads across its columns. */}
                <div className="hidden @max-[40rem]:flex flex-wrap items-center gap-x-2 gap-y-1 mt-1.5 font-mono text-[10px] leading-snug text-dim">
                    {when && <span className={cx(mine ? 'text-accent' : late && 'text-risk')}>{when}</span>}
                    {countdown && <span className={cx(live ? 'text-ok' : mine ? 'text-accent' : late ? 'text-risk' : 'text-dim')}>{countdown}</span>}
                    {seats && <span>{seats}</span>}
                    {left !== null && <span data-testid="row-series-left-phone">{left} left</span>}
                    <span className="text-faint">{opCode(op.id)}</span>
                    {overlaps && <span className="text-warn">Overlaps <span {...opCaptureMark(overlaps)}>{shortOpName(overlaps.name)}</span></span>}
                </div>
            </div>
            {/* A date further out ("12 OCT 19:00") is wider than a time: its column is too, and it never wraps. */}
            <span className={cx('shrink-0 font-mono text-[11px] leading-none whitespace-nowrap @max-[40rem]:hidden', lane === 'later' ? 'w-[88px]' : 'w-[64px]', mine ? 'text-accent' : late ? 'text-risk' : 'text-dim')}>
                {when}
            </span>
            {countdown ? (
                <span
                    className={cx(
                        CHIP, 'shrink-0 @max-[40rem]:hidden',
                        live ? 'text-ok border-ok/30 bg-ok/8' : mine ? 'text-accent border-accent-line bg-accent-soft' : late ? 'text-risk border-risk/30 bg-risk/8' : 'text-dim border-line-strong',
                    )}
                >
                    {countdown}
                </span>
            ) : null}
            <span className="flex-1 min-w-0 @max-[40rem]:hidden" aria-hidden="true" />
            {(joint || op.isTraining || left !== null) && (
                <span className={cx('hidden items-center gap-2 min-w-0 shrink', near ? '@min-[58rem]:flex' : '@min-[40rem]:flex')}>
                    {left !== null && (
                        <span className={cx(CHIP, 'text-mute border-line-strong font-medium')} data-testid="row-series-left">
                            <i className="fa-solid fa-repeat text-[8px]" aria-hidden="true" />{left} left
                        </span>
                    )}
                    {joint && <span className={cx(CHIP, 'text-info border-info/30 bg-info/8 font-medium')}>{joint}</span>}
                    {op.isTraining && <span className={cx(CHIP, 'text-mute border-line-strong font-medium')}>Training</span>}
                </span>
            )}
            {/* Signature touch 05: a near row's seats are the kit strip, one cell a seat, the viewer's own in the accent. */}
            {seats !== null && (near && op.seatSummary && op.seatSummary.total > 0 ? (
                <SeatStrip
                    size="sm"
                    total={op.seatSummary.total}
                    claimed={op.seatSummary.claimed}
                    mine={op.seatSummary.mine}
                    data-testid="row-seats"
                    className="w-[132px] @min-[50rem]:w-[150px] shrink-0 @max-[40rem]:hidden"
                />
            ) : (
                <span className="shrink-0 font-mono text-[10px] leading-none text-dim whitespace-nowrap @max-[40rem]:hidden">{seats}</span>
            ))}
            {near && faces.people.length > 0 && (
                <span className="hidden @min-[50rem]:flex items-center w-[76px] shrink-0" aria-label={`${faces.people.length + faces.more} on the roster`} data-testid="row-faces">
                    {/* Each face peeks as the roster's chip does; the row's own click is not a face's (a link inside the row is its own). */}
                    {faces.people.map((p, i) => (
                        <MemberPeek key={p.id} userId={p.id} now={now} className={i > 0 ? '-ml-[7px]' : undefined}>
                            <MemberAvatar person={p} size={24} now={now} className="ring-2 ring-panel rounded-full" />
                        </MemberPeek>
                    ))}
                    {faces.more > 0 && (
                        <span className="-ml-[7px] size-6 shrink-0 rounded-full ring-2 ring-panel bg-well font-mono text-[9.5px] leading-6 text-center text-dim" aria-hidden="true">+{faces.more}</span>
                    )}
                </span>
            )}
            <RowCtaButton op={op} cta={cta} onCta={onCta} sending={given !== undefined} />
            <Glyph icon="fa-solid fa-chevron-right text-[10px]" className="text-trace @max-[40rem]:hidden" />
        </div>
    );
}

/**
 * The row's call to action as drawn: a mono chip that is a button when there is something to do. A seat is optional
 * (the Operations rework): off the roster the row answers (I'm in, Maybe) while the answer can be given; on it
 * without a seat it says so and opens Admin & Logistics, where the seats are.
 */
export function RowCtaButton({ op, cta, onCta, sending = false }: { op: HydratedOperation; cta: RowCta; onCta: LaneRowProps['onCta']; sending?: boolean }) {
    const click = () => onCta(op, cta);
    switch (cta.kind) {
        case 'code':
            return (
                <button type="button" onClick={click} className={cx(CHIP, 'shrink-0 text-risk border-risk/30 bg-risk/8 hover:bg-risk/15', FOCUS)}>
                    <i className="fa-solid fa-key" aria-hidden="true" /> Enter the code
                </button>
            );
        case 'mine':
            return (
                <button type="button" onClick={click} title={`Your seat · ${cta.seat}`} aria-label={`Your seat · ${cta.seat}`} className={cx(CHIP, 'shrink-0 min-w-0 max-w-[150px] text-ok border-ok/30 bg-ok/8 hover:bg-ok/15', FOCUS)}>
                    <i className="fa-solid fa-chair" aria-hidden="true" />
                    {/* The row says the seat; the element rides the label. */}
                    <span className="truncate">Your seat<span className="@max-[56rem]:hidden"> · {cta.label}</span></span>
                </button>
            );
        case 'in':
            return (
                // Being sent: said at once, and not yet a way in, so the second tap of a double tap never opens the operation.
            <button type="button" onClick={click} disabled={sending} aria-label="You're in, no seat yet" className={cx(CHIP, 'shrink-0 text-ok border-ok/30 bg-ok/8 hover:bg-ok/15', FOCUS)}>
                    <i className="fa-solid fa-check" aria-hidden="true" /> You&apos;re in
                </button>
            );
        case 'answer':
            return (
                <span className="flex shrink-0 items-center gap-1.5" role="group" aria-label={`Your answer for ${op.name}`}>
                    <button
                        type="button"
                        onClick={() => onCta(op, cta, 'in')}
                        className={cx(CHIP, 'border-transparent bg-accent text-on-accent hover:bg-accent-hover', FOCUS)}
                    >
                        I&apos;m in
                    </button>
                    <button
                        type="button"
                        onClick={() => onCta(op, cta, 'maybe')}
                        aria-pressed={cta.current === 'maybe'}
                        className={cx(
                            CHIP,
                            cta.current === 'maybe' ? 'text-warn border-warn/40 bg-warn/10' : 'text-mute border-line-strong hover:text-ink',
                            FOCUS,
                        )}
                    >
                        Maybe
                    </button>
                </span>
            );
        case 'open':
            return (
                <button type="button" onClick={click} className={cx(CHIP, 'shrink-0 text-mute border-line-strong hover:text-ink', FOCUS)}>
                    Open
                </button>
            );
        case 'debrief':
            return (
                <button type="button" onClick={click} className={cx(CHIP, 'shrink-0 text-mute border-line-strong hover:text-ink', FOCUS)}>
                    Debrief
                </button>
            );
        default:
            return null;
    }
}

/**
 * A PIN operation the viewer is off the roster of: when it runs and what kind it is, and nothing
 * else — no name, no brief, no roster — until the code is entered.
 */
function StubRow({ op, lane, timeZone, onOpen, onCta }: Pick<LaneRowProps, 'op' | 'lane' | 'timeZone' | 'onOpen' | 'onCta'>) {
    const when = whenWords(op, lane, timeZone);
    return (
        <div
            data-testid="lane-row"
            data-op={op.id}
            data-withheld="code"
            className="flex items-center gap-2.5 px-4 h-14 border-b border-line-2 last:border-b-0 @max-[40rem]:h-auto @max-[40rem]:py-3"
        >
            <Glyph icon="fa-solid fa-user-secret text-[13px]" className="w-4 justify-center text-risk" />
            <div className="min-w-[150px] basis-[250px] shrink grow-0 @max-[40rem]:grow @max-[40rem]:min-w-0">
                <button
                    type="button"
                    onClick={() => onOpen(op)}
                    className={cx('block max-w-full truncate text-left text-[13px] font-semibold leading-tight text-ink-2 rounded-sm', FOCUS)}
                >
                    Classified · code required
                </button>
                <div className="mt-[7px] font-mono text-[9.5px] leading-none text-faint truncate">
                    {String(op.type ?? '').toUpperCase()}
                    <span className="hidden @max-[40rem]:inline">{when ? ` · ${when}` : ''}</span>
                </div>
            </div>
            <span className="w-[64px] shrink-0 font-mono text-[11px] leading-none text-faint @max-[40rem]:hidden">{when}</span>
            <span className="flex-1 min-w-0 @max-[40rem]:hidden" aria-hidden="true" />
            <span className="hidden @min-[48rem]:flex items-center gap-2 text-[11px] italic text-dim min-w-0 shrink">
                <Glyph icon="fa-solid fa-lock text-[10px]" className="text-risk" />
                <span className="truncate">Details withheld until you enter the code</span>
            </span>
            <RowCtaButton op={op} cta={{ kind: 'code' }} onCta={onCta} />
            <Glyph icon="fa-solid fa-key text-[10px]" className="text-trace @max-[40rem]:hidden" />
        </div>
    );
}
