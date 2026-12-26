import React, { useMemo } from 'react';
import type { HydratedOperation } from '../../../../types';
import { FigureCard, MonoLabel } from '../../../shared/ui';
import { cx } from '../../../shared/ui/surface/cx';
import { MONTH_WORDS, seatWords, type LaneClock } from '../../../../lib/operations/lanes';
import type { OperationsWindow } from '../../../../lib/operations/listWindow';
import { CHIP, FOCUS } from './LaneRow';
import { opCaptureMark, type CentreAnswer } from './centreModel';
import { owedAnswers, whenShort, yourMonth } from './answerPanel';

export interface CalendarAnswerPanelProps {
    /** The board's operations (a joint invite the org has not accepted is not among them). */
    ops: readonly HydratedOperation[];
    clock: LaneClock;
    /** The month the calendar is on (a week or a day: the month it falls in). */
    month: { year: number; month: number };
    orgId: string | null;
    window: OperationsWindow | null | undefined;
    /** The answers just given, by operation: its row says so in place and leaves with the read after it. */
    given: ReadonlyMap<string, CentreAnswer>;
    /** I'm in and Pass: the centre's own answer (operation:set_intent), its refusal said by the centre. */
    onAnswer: (op: HydratedOperation, intent: 'in' | 'cant') => void;
    onOpen: (op: HydratedOperation) => void;
}

/**
 * The calendar's side panel (canvas 1j), at the head of the rail while the calendar is on: the viewer's operations still
 * waiting on their answer, answered in place, and their month in two counts. No missed count, no show rate.
 */
export default function CalendarAnswerPanel({ ops, clock, month, orgId, window, given, onAnswer, onOpen }: CalendarAnswerPanelProps) {
    const owed = useMemo(() => owedAnswers(ops, clock, orgId, window), [ops, clock, orgId, window]);
    const mine = useMemo(() => yourMonth(ops, clock, month, orgId, window), [ops, clock, month, orgId, window]);
    const monthWord = MONTH_WORDS[month.month - 1] ?? '';
    return (
        <>
            <section className="rounded-[12px] border border-accent-line bg-accent-soft/40 px-4 py-[15px]" aria-labelledby="owed-answers" data-testid="owed-answers">
                <MonoLabel as="h2" id="owed-answers" size="sm" tone="accent" weight="bold" className="tracking-[0.16em]">You owe an answer</MonoLabel>
                {owed.rows.length === 0 ? (
                    <p className="mt-3 text-[12px] leading-relaxed text-dim" data-testid="owed-none">
                        {owed.whole ? 'Nothing is waiting on you.' : owed.unread ? 'Some answers could not be read.' : 'Nothing in the list is waiting on you.'}
                    </p>
                ) : (
                    <ul className="mt-3 flex flex-col gap-2">
                        {owed.rows.map((op) => {
                            const said = given.get(op.id);
                            const line = [whenShort(op, clock), op.organizationId && orgId && op.organizationId !== orgId ? 'Joint' : seatWords(op.seatSummary)]
                                .filter(Boolean).join(' · ');
                            return (
                                <li key={op.id} className="flex items-center gap-2 rounded-[9px] border border-line bg-panel px-3 py-2.5" data-testid="owed-row" {...opCaptureMark(op)}>
                                    <button type="button" onClick={() => onOpen(op)} className={cx('min-w-0 flex-1 rounded-sm text-left', FOCUS)}>
                                        <span className="block truncate text-[12px] font-semibold leading-tight text-ink">{op.name}</span>
                                        {line && <span className="mt-1.5 block truncate font-mono text-[9.5px] uppercase leading-none text-faint">{line}</span>}
                                    </button>
                                    <span className="flex shrink-0 items-center gap-1.5" role="group" aria-label={`Your answer for ${op.name}`}>
                                        <button
                                            type="button"
                                            onClick={() => onAnswer(op, 'in')}
                                            disabled={said !== undefined}
                                            aria-pressed={said === 'in'}
                                            className={cx(CHIP, said === 'in' ? 'text-ok border-ok/30 bg-ok/8' : 'border-transparent bg-accent text-on-accent hover:bg-accent-hover', 'max-md:min-h-11', FOCUS)}
                                        >
                                            {said === 'in' ? <><i className="fa-solid fa-check" aria-hidden="true" /> You&apos;re in</> : <>I&apos;m in</>}
                                        </button>
                                        <button
                                            type="button"
                                            onClick={() => onAnswer(op, 'cant')}
                                            disabled={said !== undefined}
                                            aria-pressed={said === 'cant'}
                                            className={cx(CHIP, said === 'cant' ? 'text-ink border-line-strong bg-well' : 'text-mute border-line-strong hover:text-ink', 'max-md:min-h-11', FOCUS)}
                                        >
                                            Pass
                                        </button>
                                    </span>
                                </li>
                            );
                        })}
                    </ul>
                )}
                {owed.rows.length > 0 && (owed.more > 0 || !owed.whole) && (
                    <p className="mt-2.5 text-[11px] leading-snug text-dim" data-testid="owed-more">
                        {owed.whole ? `${owed.more} more in the list.` : 'There may be more in the list.'}
                    </p>
                )}
            </section>
            <section className="rounded-[12px] border border-line bg-panel px-4 py-[15px]" aria-labelledby="your-month" data-testid="your-month">
                <MonoLabel as="h2" id="your-month" size="sm" tone="accent" weight="bold" className="tracking-[0.16em]">Your {monthWord}</MonoLabel>
                <div className="mt-3 grid grid-cols-2 gap-2">
                    <FigureCard label="Ops flown" count={mine.flown} tone={mine.flown ? 'ok' : 'neutral'} data-testid="your-month-flown" />
                    <FigureCard label="Coming up" count={mine.comingUp} tone={mine.comingUp ? 'accent' : 'neutral'} data-testid="your-month-coming" />
                </div>
            </section>
        </>
    );
}
