import React from 'react';
import { cx } from './cx';
import MonoLabel from './MonoLabel';
import { passageCountWords, passageDoneHiddenNarrow, passageFill, passageWordsShownNarrow } from './governmentMeasure';

/**
 * One step on the rail. `key` is the caller's stable id (the step's route word); `label` is the
 * word the canvases draw under the dot, already in the case they want it read in.
 */
export interface StepRailStep {
    key: string;
    label: string;
    /**
     * Passage only: the partial step's count, "3 of 7". The segment fills to done / of and the words carry the figure,
     * so the fill needs no second element. Read on the current step only.
     */
    count?: { done: number; of: number };
    /** Passage only: a quiet second line under the word ("Closed 12 Sep · 3 stood"). */
    note?: string;
    /**
     * Passage only: a FINISHED step whose outcome is not a success draws in that hue instead of ok: `risk` for a bill that
     * failed or was vetoed, `mute` for an act repealed since (a settled fact). Additive: absent, a done step is ok.
     */
    tone?: 'risk' | 'mute';
}

/** `md` is the pass's 26px dot (1c/1f/1g); `sm` is the 22px dot the handle-change card wears. */
export type StepRailSize = 'sm' | 'md';

export interface StepRailProps extends Omit<React.HTMLAttributes<HTMLOListElement>, 'onChange'> {
    steps: ReadonlyArray<StepRailStep>;
    /** The `key` of the step the person is on. */
    current: string;
    /** The rail's accessible name ("Setup progress"), read before the steps. */
    label: string;
    /** Steps drawn finished. Defaults to every step before `current`. */
    done?: ReadonlyArray<string>;
    /** When given, finished steps become buttons that call back with their key. */
    onGoTo?: (key: string) => void;
    size?: StepRailSize;
    /**
     * `dots` (default) is the setup rail: a dot and a word per step. `passage` is one segmented bar for an instrument
     * going through its stages (a bill's five, an election's four, a motion's two): finished segments full in ok, the
     * current one in warn and filled to its `count`, the rest an empty track, each with its word under it. A passage step
     * is never a button (`onGoTo` and `size` are the dots' alone).
     */
    variant?: 'dots' | 'passage';
}

const PASSAGE_FILL: Record<'done' | 'current', string> = { done: 'bg-ok', current: 'bg-warn' };
const PASSAGE_OUTCOME_FILL: Record<'risk' | 'mute', string> = { risk: 'bg-risk', mute: 'bg-mute' };
const PASSAGE_TONE = { done: 'ok', current: 'warn', pending: 'dim' } as const;

function PassageRail({ steps, current, label, done, className, rest }: {
    steps: ReadonlyArray<StepRailStep>; current: string; label: string; done?: ReadonlyArray<string>; className: string;
    rest: React.HTMLAttributes<HTMLOListElement>;
}) {
    const currentIndex = steps.findIndex((step) => step.key === current);
    const doneKeys = new Set(done ?? steps.slice(0, Math.max(currentIndex, 0)).map((step) => step.key));
    // In a narrow rail the finished segments that lose their words keep ONE short note ("3 done") under the first of them.
    const hiddenDone = passageDoneHiddenNarrow(steps.map((step) => step.key !== current && doneKeys.has(step.key)), currentIndex);
    return (
        <ol {...rest} role="list" aria-label={label} data-variant="passage" className={cx('@container flex items-start gap-2', className)}>
            {steps.map((step, i) => {
                const state: StepState = step.key === current ? 'current' : doneKeys.has(step.key) ? 'done' : 'pending';
                const fill = state === 'done' ? 1 : state === 'current' ? passageFill(step.count) : 0;
                const count = state === 'current' ? passageCountWords(step.count) : null;
                // In a narrow rail (a phone, a card in a row of three) only the current, next and last segments keep their
                // words, by the rail's own width (a leading run of finished stages folds into its "N done" note); a screen
                // reader hears every one.
                const shown = passageWordsShownNarrow(i, currentIndex, steps.length) && !hiddenDone?.hidden.includes(i);
                const narrow = shown ? '' : '@max-[30rem]:sr-only';
                const outcome = state === 'done' ? step.tone : undefined;
                const tone = outcome ?? PASSAGE_TONE[state];
                return (
                    <li
                        key={step.key}
                        className={cx('flex min-w-0 flex-col gap-[7px]', state === 'current' ? 'flex-[1.4_1_0%] @max-[30rem]:flex-[2.2_1_0%]' : 'flex-[1_1_0%]')}
                        data-state={state}
                        aria-current={state === 'current' ? 'step' : undefined}
                    >
                        <span aria-hidden="true" className="relative block h-1 overflow-hidden rounded-full bg-line">
                            {state !== 'pending' && fill > 0 && (
                                <span
                                    data-testid="passage-fill"
                                    className={cx('absolute inset-y-0 left-0 rounded-full', outcome ? PASSAGE_OUTCOME_FILL[outcome] : PASSAGE_FILL[state])}
                                    style={{ width: `${fill * 100}%` }}
                                />
                            )}
                        </span>
                        {hiddenDone && hiddenDone.at === i && (
                            <MonoLabel aria-hidden="true" size="xs" tone="ok" className="hidden whitespace-nowrap leading-[1.3] @max-[30rem]:block" data-testid="passage-done-narrow">
                                {`${hiddenDone.count} done`}
                            </MonoLabel>
                        )}
                        <span className={cx('flex min-w-0 flex-col gap-1', narrow)} data-passage-words="">
                            {/* The word and its count read as one line ("Voting · 3 of 7"), wrapping only where the segment is too narrow. */}
                            <span className="flex min-w-0 flex-wrap items-baseline gap-x-1.5 gap-y-1">
                                <MonoLabel size="xs" tone={tone} className="leading-[1.3]">{step.label}</MonoLabel>
                                {count && <MonoLabel aria-hidden="true" size="xs" tone={tone} className="leading-[1.3]">·</MonoLabel>}
                                {count && <MonoLabel size="xs" tone={tone} className="whitespace-nowrap leading-[1.3] tabular-nums" data-testid="passage-count">{count}</MonoLabel>}
                            </span>
                            {step.note && <span className="font-mono text-[10.5px] leading-[1.35] text-faint">{step.note}</span>}
                        </span>
                    </li>
                );
            })}
        </ol>
    );
}

type StepState = 'done' | 'current' | 'pending';

// outline-hidden zeroes --tw-outline-style, so the ring must restore it with outline-solid.
const FOCUS = 'outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-line';

const CELL = 'flex flex-col items-center gap-[11px] w-full';

const DOT_BASE = 'relative z-base flex items-center justify-center rounded-full border';

/**
 * The three dots: done is the ok fill with dark ink; current is the org's colour EXACTLY with
 * computed ink and the glow, inside the brand's edge (`brand-edge`: the brand itself on dark, value
 * for value, for any org's colour; on light the accent, the same colour fitted for a thin mark, since
 * the exact cyan is 1.8:1 on the page and the ring is what sets the dot off); pending is the ghost
 * fill inside a hairline.
 */
const DOT: Record<StepState, string> = {
    done: 'bg-ok border-ok text-ground-2',
    current: 'bg-brand border-brand-edge text-on-brand shadow-[0_0_16px_-2px_var(--sf-accent-glow)]',
    pending: 'bg-ghost border-line text-trace',
};

const GLYPH: Record<StepState, string> = {
    done: 'fa-solid fa-check',
    current: 'fa-solid fa-circle',
    pending: 'fa-solid fa-minus',
};

interface SizeSpec {
    dot: string;
    glyph: string;
    /** The 2px connector: vertically centred on the dot, running from the previous cell's centre to this one, stopping 4px short of each dot. */
    line: string;
}

const SIZE: Record<StepRailSize, SizeSpec> = {
    md: {
        dot: 'size-[26px]',
        glyph: 'text-[10px]',
        line: 'top-[13px] left-[calc(-50%+17px)] right-[calc(50%+17px)]',
    },
    sm: {
        dot: 'size-[22px]',
        glyph: 'text-[9px]',
        line: 'top-[11px] left-[calc(-50%+15px)] right-[calc(50%+15px)]',
    },
};

/**
 * The canvases' rail: horizontal, one flex cell per step, a dot and a mono word, a 2px
 * connector that is `ok` behind the person and a hairline ahead of them. The connector INTO
 * the first step is transparent so the rail starts at a dot, not a line.
 *
 * Semantics are a list: `role="list"` on the `<ol>` (stated, because `list-style: none` makes
 * Safari drop the implicit one), `aria-current="step"` on the current item. Finished steps are
 * plain cells until `onGoTo` is given — then each becomes a `<button>` named by its word.
 */
export default function StepRail({
    steps,
    current,
    label,
    done,
    onGoTo,
    size = 'md',
    variant = 'dots',
    className = '',
    ...rest
}: StepRailProps) {
    if (variant === 'passage') return <PassageRail steps={steps} current={current} label={label} done={done} className={className} rest={rest} />;
    const currentIndex = steps.findIndex((step) => step.key === current);
    const doneKeys = new Set(done ?? steps.slice(0, Math.max(currentIndex, 0)).map((step) => step.key));
    const spec = SIZE[size];

    return (
        <ol
            {...rest}
            role="list"
            aria-label={label}
            className={cx('flex items-start', className)}
        >
            {steps.map((step, index) => {
                const state: StepState = step.key === current ? 'current' : doneKeys.has(step.key) ? 'done' : 'pending';
                const reached = state !== 'pending';
                const cell = (
                    <>
                        <span className={cx(DOT_BASE, spec.dot, DOT[state])} aria-hidden="true">
                            <i className={cx(GLYPH[state], spec.glyph)} />
                        </span>
                        <MonoLabel size="xs" tone={reached ? 'ink' : 'dim'} className="text-center leading-[1.3]">
                            {step.label}
                        </MonoLabel>
                    </>
                );
                return (
                    <li
                        key={step.key}
                        className="relative flex-1 min-w-0"
                        data-state={state}
                        aria-current={state === 'current' ? 'step' : undefined}
                    >
                        <span
                            aria-hidden="true"
                            data-testid="step-rail-line"
                            className={cx(
                                'absolute h-[2px]',
                                spec.line,
                                index === 0 ? 'bg-transparent' : reached ? 'bg-ok' : 'bg-line',
                            )}
                        />
                        {onGoTo && state === 'done' ? (
                            <button
                                type="button"
                                onClick={() => onGoTo(step.key)}
                                className={cx(CELL, 'rounded-lg cursor-pointer', FOCUS)}
                            >
                                {cell}
                            </button>
                        ) : (
                            <div className={CELL}>{cell}</div>
                        )}
                    </li>
                );
            })}
        </ol>
    );
}
