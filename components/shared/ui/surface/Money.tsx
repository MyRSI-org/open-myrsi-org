import React from 'react';
import { cx } from './cx';
import { AUEC, formatAuec, formatSignedAuec, moneyFlow } from '../../../../lib/money';

/**
 * One aUEC figure. The kit's only way to print money, so every figure in the app is tabular, grouped, whole and signed
 * the same way.
 *
 *   size    `hero` the page's focal figure (Available to spend) · `lg` a rail or a card figure · `row` a ledger row ·
 *           `inline` a figure inside a sentence.
 *   sign    `none` a balance or a total (no sign, ink) · `signed` a movement (+ / −, in the ok / risk hue) · `flow`
 *           a movement read three ways: arrow + sign + the word IN / OUT (1q "sign three ways"; colour is the third
 *           carrier, never the first). `paired` is the third way: `net 0` + PAIRED (a reversal or a transfer).
 *   state   `confirmed` full ink · `pending` dimmed in the warn hue (a hero or lg figure adds a waiting bar that breathes, the module's one
 *           loop; it folds under reduced motion and the word Pending beside it carries the meaning) · `rejected` and `withdrawn` dim ·
 *           `reversed` struck through.
 *
 * The figure is announced once, in words ("minus 412,000 aUEC, out, pending"); the drawn glyphs are hidden from
 * assistive tech. A non-finite amount renders nothing: unavailable is the caller's to say, never a zero.
 */
export type MoneySize = 'hero' | 'lg' | 'row' | 'inline';
export type MoneySign = 'none' | 'signed' | 'flow';
export type MoneyState = 'confirmed' | 'pending' | 'rejected' | 'withdrawn' | 'reversed';
export type MoneyTone = 'auto' | 'ink' | 'mute' | 'accent' | 'ok' | 'warn' | 'risk';

export interface MoneyProps extends Omit<React.HTMLAttributes<HTMLSpanElement>, 'children'> {
    amount: number;
    size?: MoneySize;
    sign?: MoneySign;
    state?: MoneyState;
    /** `aUEC` after the figure. Default: on for hero and lg, off for row and inline. */
    unit?: boolean;
    /** Overrides the hue `auto` picks (in ok · out risk · balance ink · pending warn). */
    tone?: MoneyTone;
    /** A movement that nets to zero by construction (a reversal pair, a transfer): `net 0` and the PAIRED word. */
    paired?: boolean;
    /** The waiting bar under a pending figure. Default: on for hero and lg (a claim's own waiting block); off in a row or inline, where the row's tint and status word say it. `true` in a row draws it as an underline. */
    waitingBar?: boolean;
    className?: string;
}

const SIZE: Record<MoneySize, { figure: string; unit: string; glyph: string; word: string; gap: string }> = {
    hero: {
        figure: 'text-[40px] sm:text-[52px] leading-[0.95] font-bold tracking-[-0.035em]',
        unit: 'text-[13px] font-medium tracking-[0.02em] ml-2.5',
        glyph: 'text-[18px] mr-2.5',
        word: 'text-[10px] ml-2.5',
        gap: 'gap-0',
    },
    lg: {
        figure: 'text-[26px] leading-none font-bold tracking-[-0.025em]',
        unit: 'text-[11px] font-medium ml-2',
        glyph: 'text-[13px] mr-2',
        word: 'text-[9.5px] ml-2',
        gap: 'gap-0',
    },
    row: {
        figure: 'text-[14px] leading-[1.2] font-semibold',
        unit: 'text-[10px] font-medium ml-1.5',
        glyph: 'text-[10px] mr-1.5',
        word: 'text-[9px] ml-1.5',
        gap: 'gap-0',
    },
    inline: {
        figure: 'text-[1em] leading-[inherit] font-semibold',
        unit: 'text-[0.78em] font-medium ml-1',
        glyph: 'text-[0.78em] mr-1',
        word: 'text-[0.7em] ml-1',
        gap: 'gap-0',
    },
};

const TONE: Record<Exclude<MoneyTone, 'auto'>, string> = {
    ink: 'text-ink',
    mute: 'text-mute',
    accent: 'text-accent',
    ok: 'text-ok',
    warn: 'text-warn',
    risk: 'text-risk',
};

const FLOW_GLYPH = { in: 'fa-arrow-down', out: 'fa-arrow-up', none: 'fa-link' } as const;
const FLOW_WORD = { in: 'IN', out: 'OUT', none: 'PAIRED' } as const;
const STATE_SPOKEN: Record<MoneyState, string | null> = { confirmed: null, pending: 'pending', rejected: 'rejected', withdrawn: 'withdrawn', reversed: 'reversed' };

function autoTone(sign: MoneySign, flow: 'in' | 'out' | 'none', state: MoneyState, paired: boolean): Exclude<MoneyTone, 'auto'> {
    if (state === 'pending') return 'warn';
    if (state === 'reversed' || state === 'rejected' || state === 'withdrawn') return 'mute';
    if (paired) return 'mute';
    if (sign === 'none') return 'ink';
    return flow === 'in' ? 'ok' : flow === 'out' ? 'risk' : 'mute';
}

export default function Money({
    amount, size = 'row', sign = 'none', state = 'confirmed', unit, tone = 'auto', paired = false, waitingBar, className = '', ...rest
}: MoneyProps) {
    const unsigned = formatAuec(amount);
    if (unsigned === null) return null;
    const s = SIZE[size];
    const flow = paired ? 'none' : moneyFlow(amount);
    const shown = paired ? 'net 0' : sign === 'none' ? unsigned : (formatSignedAuec(amount) ?? unsigned);
    const hue = tone === 'auto' ? autoTone(sign, flow, state, paired) : tone;
    const showUnit = unit ?? (size === 'hero' || size === 'lg');
    const showFlow = sign === 'flow' || paired;
    const bar = state === 'pending' && (waitingBar ?? (size === 'hero' || size === 'lg'));
    const underline = bar && (size === 'row' || size === 'inline');

    const spokenSign = paired ? 'net zero, paired' : sign === 'none' ? unsigned : flow === 'in' ? `plus ${unsigned}` : flow === 'out' ? `minus ${unsigned}` : unsigned;
    const spoken = [
        paired ? spokenSign : `${spokenSign} ${AUEC}`,
        showFlow && !paired ? FLOW_WORD[flow].toLowerCase() : null,
        STATE_SPOKEN[state],
    ].filter(Boolean).join(', ');

    return (
        <span
            data-money=""
            data-money-state={state}
            data-flow={flow}
            className={cx('relative inline-flex flex-col max-w-full align-baseline', size === 'hero' || size === 'lg' ? 'items-start' : 'items-end', className)}
            {...rest}
        >
            <span className="sr-only">{spoken}</span>
            <span aria-hidden="true" className={cx('inline-flex items-baseline whitespace-nowrap font-mono tabular-nums', TONE[hue], s.gap)}>
                {showFlow && <i className={cx('fa-solid self-center', FLOW_GLYPH[flow], s.glyph)} />}
                <span
                    className={cx(
                        s.figure,
                        state === 'pending' && 'opacity-90',
                        (state === 'rejected' || state === 'withdrawn') && 'opacity-60',
                        state === 'reversed' && 'line-through decoration-[1.5px] decoration-current/70',
                    )}
                >
                    {shown}
                </span>
                {showUnit && !paired && <span className={cx('text-faint font-sans', s.unit)}>{AUEC}</span>}
                {showFlow && <span className={cx('font-mono font-semibold tracking-[0.12em] text-faint', s.word)}>{FLOW_WORD[flow]}</span>}
            </span>
            {bar && (
                <span aria-hidden="true" data-waiting-bar="" className={cx('block overflow-hidden rounded-full bg-well', underline ? 'mt-1 h-[2px] w-full' : 'mt-2.5 h-1 w-full max-w-[220px]')}>
                    <span className="sf-wait block h-full w-[42%] rounded-full bg-warn" />
                </span>
            )}
        </span>
    );
}
