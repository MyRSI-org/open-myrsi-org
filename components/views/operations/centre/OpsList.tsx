import React from 'react';
import { OperationStatus, type HydratedOperation } from '../../../../types';
import { ActionButton, MemberChip, MonoLabel, RowTable, type Column, type MonoLabelTone } from '../../../shared/ui';
import { cx } from '../../../shared/ui/surface/cx';
import {
    CHECKLIST_SHORT_WORDS, LANE_WORDS, PAST_WORD, closedOnWords, countdownWords, draftProgress, isWithheld, jointWords, opCode, seatWords, startMsOf, whenWords,
    type LaneClock, type LaneKey,
} from '../../../../lib/operations/lanes';
import { opCaptureMark, paintedCta, rowLaneOf, seriesLeftOf, shortOpName, typeIconOf, typeLine, type CentreAnswer, type ListItem, type ListLane, type RowCta } from './centreModel';
import { CHIP, RowCtaButton } from './LaneRow';
import { WikiText } from '../../wiki/reader/WikiText';

/** The status rail and its word, one colour per lane (1c: "a coloured rail plus a word"); Past wears Recently closed's. */
const RAIL: Readonly<Record<ListLane, string>> = Object.freeze({
    live: 'bg-ok', tonight: 'bg-accent', week: 'bg-info', later: 'bg-mute', planning: 'bg-dim', closed: 'bg-trace', past: 'bg-trace',
});
const WORD_TONE: Readonly<Record<ListLane, MonoLabelTone>> = Object.freeze({
    live: 'ok', tonight: 'accent', week: 'info', later: 'mute', planning: 'mute', closed: 'faint', past: 'faint',
});
const wordOf = (lane: ListLane): string => (lane === 'past' ? PAST_WORD : LANE_WORDS[lane]);

export interface OpsListProps {
    /** A lane's rows, or Past's: "Closed", the close date with its year, the debrief as its call. */
    rows: readonly ListItem[];
    clock: LaneClock;
    /** Another operation sharing each one's window (advisory). */
    overlaps: Map<string, HydratedOperation[]>;
    onOpen: (op: HydratedOperation) => void;
    onCta: (op: HydratedOperation, cta: RowCta, intent?: 'in' | 'maybe') => void;
    /** The answers just given, by operation, each until the read after it (paintedCta). */
    given: ReadonlyMap<string, CentreAnswer>;
}

/**
 * The Operations Centre's List view (Org Dashboard 1c's queue): one row per operation, full width, a status rail and
 * the lane's word, the flags inline, the row opening its operation as a lane row does and its chevron expanding the
 * brief underneath. A PIN operation the viewer is off the roster of says when it runs and nothing else, as its lane
 * row does, and opens on the code. On a phone a row is two lines.
 */
export default function OpsList({ rows, clock, overlaps, onOpen, onCta, given }: OpsListProps) {
    const columns: Column<ListItem>[] = [
        {
            key: 'status',
            header: 'Status',
            width: '124px',
            phone: true,
            render: ({ lane, op }) => <StatusCell lane={lane} op={op} clock={clock} onCta={onCta} given={given.get(op.id)} />,
        },
        {
            // The name, its flags inline beside it where they scan (1c's CAUTION beside the client).
            key: 'operation',
            header: 'Operation',
            width: 'minmax(0,1fr)',
            phone: true,
            render: ({ lane, op }) => (
                <span className="flex min-w-0 flex-col" {...opCaptureMark(op)}>
                    <span className="flex min-w-0 items-center gap-2.5">
                        {isWithheld(op) ? (
                            <>
                                <i className="fa-solid fa-user-secret w-4 shrink-0 text-center text-[12px] text-risk" aria-hidden="true" />
                                <span className="shrink-0 text-[13px] font-semibold text-ink-2">Classified · code required</span>
                            </>
                        ) : (
                            <>
                                <i className={cx('fa-solid w-4 shrink-0 text-center text-[12px]', typeIconOf(op.type), op.status === OperationStatus.Active ? 'text-ok' : 'text-mute')} aria-hidden="true" />
                                <span className="min-w-0 break-words text-[13px] font-semibold text-ink md:truncate" data-testid="ops-list-name">{op.name}</span>
                            </>
                        )}
                    </span>
                    {/* Under the name: the column cannot hold both, and a name is never the one to go. */}
                    <span className="hidden min-w-0 pl-[26px] pt-1 sm:flex sm:empty:hidden"><Flags lane={rowLaneOf(lane)} op={op} overlap={overlaps.get(op.id)?.[0] ?? null} /></span>
                    <PhoneLine lane={rowLaneOf(lane)} op={op} overlap={overlaps.get(op.id)?.[0] ?? null} />
                </span>
            ),
        },
        {
            key: 'when',
            header: 'When',
            // A late one's words are the widest the cell says: "00:00 · LATE · T+23H 59M" is 24 mono characters at 11px (6.6px
            // each, 158.4px), one late by 100 days or more 25 (165px). RowTable cuts a cell, so the track holds all of them.
            width: '168px',
            inRegion: false,
            render: ({ lane, op }) => <WhenWords lane={lane} op={op} clock={clock} />,
        },
        {
            key: 'seats',
            header: 'Seats',
            width: '104px',
            hideBelow: 'md',
            // Below md the name's second line says the seats (PhoneLine), so the opened row does not say them again.
            inRegion: false,
            render: ({ op }) => <span className="font-mono text-[11px] text-dim">{isWithheld(op) ? '' : (seatWords(op.seatSummary) ?? '')}</span>,
        },
        {
            key: 'act',
            header: <span className="sr-only">Your answer</span>,
            width: '160px',
            align: 'end',
            inRegion: false,
            render: ({ lane, op }) => (
                <span className="flex justify-end">
                    <RowCtaButton op={op} cta={paintedCta(op, rowLaneOf(lane), given.get(op.id))} onCta={onCta} sending={given.has(op.id)} />
                </span>
            ),
        },
    ];

    return (
        <RowTable<ListItem>
            columns={columns}
            rows={rows as ListItem[]}
            rowKey={({ op }) => op.id}
            caption="Operations"
            onRowClick={({ op }) => onOpen(op)}
            renderExpanded={({ lane, op }) => <Expanded lane={rowLaneOf(lane)} op={op} overlap={overlaps.get(op.id)?.[0] ?? null} onOpen={onOpen} onCta={onCta} />}
            data-testid="ops-list"
        />
    );
}

/** The rail and the lane's word, the code under it; on a phone the time and the row's answer ride this line. */
function StatusCell({ lane, op, clock, onCta, given }: { lane: ListLane; op: HydratedOperation; clock: LaneClock; onCta: OpsListProps['onCta']; given: CentreAnswer | undefined }) {
    return (
        <span className="flex min-w-0 items-center gap-2.5" data-testid="ops-list-status" data-lane={lane}>
            <span className={cx('h-[22px] w-1 shrink-0 rounded-full', RAIL[lane])} aria-hidden="true" />
            <span className="flex min-w-0 flex-col gap-1.5">
                <MonoLabel size="xs" weight="bold" tone={WORD_TONE[lane]} className="tracking-[0.1em] whitespace-nowrap">{wordOf(lane)}</MonoLabel>
                {!isWithheld(op) && <span className="hidden font-mono text-[9.5px] leading-none text-faint sm:inline">{opCode(op.id)}</span>}
            </span>
            <span className="flex min-w-0 flex-1 items-center justify-end gap-2 sm:hidden">
                {/* Wraps between the time and the countdown rather than cutting the LATE word off a narrow phone. */}
                <span className="min-w-0 text-right font-mono text-[10.5px] text-dim"><WhenWords lane={lane} op={op} clock={clock} wrap /></span>
                <RowCtaButton op={op} cta={paintedCta(op, rowLaneOf(lane), given)} onCta={onCta} sending={given !== undefined} />
            </span>
        </span>
    );
}

/** When it runs (or ran), in the viewer's zone; a live or tonight's operation adds its countdown. A Past row: its close date and year. */
function WhenWords({ lane, op, clock, wrap = false }: { lane: ListLane; op: HydratedOperation; clock: LaneClock; wrap?: boolean }) {
    const when = lane === 'past' ? closedOnWords(op, clock.timeZone) : whenWords(op, lane, clock.timeZone);
    const start = startMsOf(op);
    const live = op.status === OperationStatus.Active;
    // Late as the lanes say it (LaneRow): the word on its countdown and the risk tone, never the warn tone alone (the Amber preset's hue).
    const late = !live && lane === 'tonight' && start !== null && start < clock.now;
    const countdown = live
        ? (op.activeStartTime ? countdownWords(Date.parse(op.activeStartTime), clock.now) : null)
        : lane === 'tonight' && start !== null ? (late ? `LATE · ${countdownWords(start, clock.now)}` : countdownWords(start, clock.now)) : null;
    return (
        <span className={cx('font-mono text-[11px]', !wrap && 'whitespace-nowrap', live ? 'text-ok' : late ? 'text-risk' : 'text-dim')}>
            {/* The countdown takes the row's tone when it is late or live (the LATE word was drawn faint). */}
            <span className="whitespace-nowrap">{when}</span>{countdown ? <>{' '}<span className={cx('whitespace-nowrap', late ? 'text-risk' : live ? 'text-ok' : 'text-faint')}>· {countdown}</span></> : null}
        </span>
    );
}

/**
 * A narrow row's second line, under the name: the seats and an overlap, as a lane row's phone line has them, so the
 * overlap advisory shows at every width and the seats need no opening of the row. The seats ride it until the Seats
 * column shows (md), the overlap and a draft's progress until the inline flags do (sm); a long name wraps rather than being cut (the
 * name itself wraps below md, where the Operation column is narrowest, and is cut only from md). A withheld
 * row has neither.
 */
function PhoneLine({ lane, op, overlap }: { lane: LaneKey; op: HydratedOperation; overlap: HydratedOperation | null }) {
    if (isWithheld(op)) return null;
    const seats = seatWords(op.seatSummary);
    const left = seriesLeftOf(op, lane);
    // A draft's progress too: the inline flags (where it sits from sm) are hidden on a phone, so it rode only the opened row.
    const draft = lane === 'planning' ? draftProgress(op) : null;
    if (!seats && !overlap && left === null && !draft) return null;
    return (
        <span className={cx('mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 pl-[26px] font-mono text-[10px] leading-snug whitespace-normal text-dim', seats ? 'md:hidden' : 'sm:hidden')} data-testid="ops-list-phone-line">
            {seats && <span>{seats}</span>}
            {draft && <span className="sm:hidden" data-testid="ops-list-phone-draft">Draft · {draft.pct}%</span>}
            {left !== null && <span className="sm:hidden">{left} left</span>}
            {overlap && <span className="text-warn sm:hidden">Overlaps <span {...opCaptureMark(overlap)}>{shortOpName(overlap.name)}</span></span>}
        </span>
    );
}

/** The flags inline, where they scan (1c): joint, training, a draft's progress, an overlap. */
function Flags({ lane, op, overlap }: { lane: LaneKey; op: HydratedOperation; overlap: HydratedOperation | null }) {
    if (isWithheld(op)) {
        return (
            <span className="flex min-w-0 items-center gap-2 text-[11.5px] italic text-dim max-md:hidden">
                <i className="fa-solid fa-lock shrink-0 text-[10px] text-risk" aria-hidden="true" />
                <span className="truncate">Details withheld until you enter the code</span>
            </span>
        );
    }
    const joint = jointWords(op);
    const draft = lane === 'planning' ? draftProgress(op) : null;
    const left = seriesLeftOf(op, lane);
    if (!joint && !op.isTraining && !draft && !overlap && left === null) return null;
    return (
        <span className="flex min-w-0 items-center gap-1.5 overflow-hidden" data-testid="ops-list-flags">
            {draft && <span className={cx(CHIP, 'text-mute border-line-strong font-medium')}>Draft · {draft.pct}%</span>}
            {left !== null && (
                <span className={cx(CHIP, 'text-mute border-line-strong font-medium')} data-testid="row-series-left">
                    <i className="fa-solid fa-repeat text-[8px]" aria-hidden="true" />{left} left
                </span>
            )}
            {joint && <span className={cx(CHIP, 'text-info border-info/30 bg-info/8 font-medium')}>{joint}</span>}
            {op.isTraining && <span className={cx(CHIP, 'text-mute border-line-strong font-medium')}>Training</span>}
            {overlap && <span className={cx(CHIP, 'text-warn border-warn/30 bg-warn/8 font-medium')} data-testid="row-overlap">Overlaps <span {...opCaptureMark(overlap)}>{shortOpName(overlap.name)}</span></span>}
        </span>
    );
}

/** Under the row: the brief and the way in, beside who commands it and what it is. */
function Expanded({ lane, op, overlap, onOpen, onCta }: { lane: LaneKey; op: HydratedOperation; overlap: HydratedOperation | null; onOpen: OpsListProps['onOpen']; onCta: OpsListProps['onCta'] }) {
    if (isWithheld(op)) {
        return (
            <div className="flex flex-wrap items-center gap-3" data-testid="ops-list-expanded">
                <p className="text-[13px] text-ink-2">Details withheld until you enter the code.</p>
                <ActionButton size="sm" icon={<i className="fa-solid fa-key" />} onClick={() => onCta(op, { kind: 'code' })}>Enter the code</ActionButton>
            </div>
        );
    }
    const draft = lane === 'planning' ? draftProgress(op) : null;
    return (
        <div className="grid gap-x-6 gap-y-4 sm:grid-cols-[minmax(0,1.7fr)_minmax(0,1fr)]" data-testid="ops-list-expanded" {...opCaptureMark(op)}>
            <div className="min-w-0">
                <MonoLabel as="h3" size="xs" weight="bold" tone="accent" className="tracking-[0.16em]">Briefing</MonoLabel>
                <p className="mt-2 text-[13.5px] leading-relaxed text-ink-2 [text-wrap:pretty]" data-testid="ops-list-briefing">
                    {op.description?.trim() ? <WikiText text={op.description.trim()} segments={op.textLinks?.description} unavailable={op.textLinksUnavailable} /> : 'No briefing yet.'}
                </p>
                {/* On a phone the row has no room for its other flags: they are said here (the overlap is on the row). */}
                <div className="mt-2 sm:hidden"><Flags lane={lane} op={op} overlap={null} /></div>
                {draft && (
                    <p className="mt-2 font-mono text-[10.5px] uppercase text-faint">
                        {draft.missing.length ? `Missing: ${draft.missing.map((k) => CHECKLIST_SHORT_WORDS[k]).join(' · ')}` : 'Ready to publish'}
                    </p>
                )}
                <div className="mt-3 flex flex-wrap gap-2">
                    <ActionButton size="sm" trailing={<i className="fa-solid fa-arrow-right" />} onClick={() => onOpen(op)}>Open the operation</ActionButton>
                </div>
            </div>
            <dl className="flex min-w-0 flex-col gap-3">
                <div>
                    <MonoLabel as="dt" size="xs" weight="bold" tone="accent" className="tracking-[0.16em]">Commander</MonoLabel>
                    <dd className="mt-1.5">{op.owner ? <MemberChip userId={op.owner.id} person={op.owner} density="row" /> : <span className="text-[12.5px] text-dim">Not named</span>}</dd>
                </div>
                <div>
                    <MonoLabel as="dt" size="xs" weight="bold" tone="accent" className="tracking-[0.16em]">Kind</MonoLabel>
                    <dd className="mt-1.5 font-mono text-[11px] text-ink-2">{typeLine(op)} · {opCode(op.id)}</dd>
                </div>
            </dl>
        </div>
    );
}
