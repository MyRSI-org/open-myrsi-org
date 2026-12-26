import React, { ReactNode } from 'react';
import { cx } from './cx';
import { COMB_CONDITIONS, COMB_MAX_TEETH, combFits, combTotal, conditionWords, levelTone, type CombCondition, type LevelTone } from './logisticsMeasure';

export type CombSize = 'sm' | 'md';

export interface CombProps extends Omit<React.HTMLAttributes<HTMLDivElement>, 'children' | 'role'> {
    /**
     * Units held now, by condition (missing conditions are none). A plain count when the conditions are not known
     * (a short line): its teeth then take the holding's status against the level, never a condition it does not have.
     */
    held: Partial<Record<CombCondition, number>> | number;
    /** The level the org set for the item: empty teeth are drawn up to it. Null or absent: no empty teeth. */
    level?: number | null;
    /**
     * The words beside the teeth. Defaults to "7 of 12" (a level) or "7 held"; pass your own ("7 here · 6 out").
     * Whatever is passed, the accessible name says the figure and the conditions.
     */
    words?: ReactNode;
    /** Print the conditions under the words ("4 good · 2 worn · 1 damaged"). */
    showConditions?: boolean;
    size?: CombSize;
    /** Teeth drawn at most (≤ 24). Past it the comb becomes a proportional strip with the same hues. */
    max?: number;
    /**
     * `held` is a plain count of places taken and the teeth are the places, filled in the accent up to `capacity` and
     * empty after; a count over capacity draws its extra teeth in warn and says how many over. Never a percentage.
     * Replaces `level` when given.
     */
    capacity?: number | null;
    /**
     * Capacity mode only: the teeth share the width the comb is given (each tooth flexes), so a berth's comb fills its
     * cell. Meant for up to 12 places; past that, fixed `size="sm"` teeth.
     */
    fill?: boolean;
    /**
     * A row whose point is the shortage: below the level, the held teeth (or the strip) take its status, warn, or
     * risk with none left, in place of their conditions. At or over the level the conditions show as usual.
     */
    shortTone?: boolean;
    /** A strip with no level spans this many units (the place's largest line), so lines at one place read together. */
    scale?: number | null;
    className?: string;
}

const TOOTH_HUE: Record<CombCondition, string> = {
    good: 'bg-ok',
    worn: 'bg-warn',
    damaged: 'bg-risk',
    // Broken shares damaged's hue (colour is status: both are out of service) and is drawn hollowed so the two read apart.
    broken: 'bg-risk/45',
};
const STATUS_HUE: Record<LevelTone, string> = { ok: 'bg-ok', warn: 'bg-warn', risk: 'bg-risk', neutral: 'bg-mute' };
const STATUS_WORDS: Record<LevelTone, string> = { ok: 'text-ok', warn: 'text-warn', risk: 'text-risk', neutral: 'text-ink' };
const TOOTH_SIZE: Record<CombSize, string> = { sm: 'w-[5px] h-4 rounded-[1.5px]', md: 'w-2.5 h-6 rounded-[3px]' };
const GAP: Record<CombSize, string> = { sm: 'gap-[3px]', md: 'gap-1' };

const grouped = (n: number): string => n.toLocaleString('en-GB');
const count = (n: number | undefined): number => (typeof n === 'number' && Number.isFinite(n) && n > 0 ? Math.floor(n) : 0);

/**
 * The COMB — discrete kit as one tooth per unit, coloured by condition, with empty teeth up to the level the org set
 * (1o: "seven of twelve is a fact; 58% is a rounding that hides which four are worn"). The teeth rise in one by one on
 * first paint and fold still under reduced motion. The words beside carry the figure; the teeth are a picture of them.
 *
 * Past 24 units a tooth per unit stops being readable, so the comb draws the same hues as a proportional strip; the
 * words stay exact either way.
 */
export default function Comb(props: CombProps) {
    if (props.capacity != null) return <CapacityComb {...props} capacity={props.capacity} />;
    return <LevelComb {...props} />;
}

/** Capacity mode (Fleet's berths): places taken of places there are. */
function CapacityComb({
    held, capacity, words, size = 'sm', max = COMB_MAX_TEETH, fill = false, className = '',
    level: _level, showConditions: _showConditions, shortTone: _shortTone, scale: _scale, ...rest
}: CombProps & { capacity: number }) {
    // The places past capacity sit after a divider, hatched and outlined: "over" reads by shape as well as hue.
    const taken = typeof held === 'number' ? count(held) : combTotal(held);
    const cap = count(capacity);
    const over = Math.max(0, taken - cap);
    const fits = combFits(taken, cap, max);
    const defaultWords = `${grouped(taken)} of ${grouped(cap)}`;
    const label = `${typeof words === 'string' ? words : defaultWords}.${over > 0 ? ` ${grouped(over)} over capacity.` : ''}`;
    const teeth: { key: string; state: 'taken' | 'over' | 'empty' }[] = [];
    if (fits) {
        for (let i = 0; i < Math.min(taken, cap); i++) teeth.push({ key: `taken-${i}`, state: 'taken' });
        for (let i = 0; i < over; i++) teeth.push({ key: `over-${i}`, state: 'over' });
        for (let i = taken; i < cap; i++) teeth.push({ key: `empty-${i}`, state: 'empty' });
    }
    const span = Math.max(taken, cap) || 1;
    return (
        <div role="img" aria-label={label} className={cx('flex items-center gap-3 min-w-0', className)} data-fits={fits ? 'teeth' : 'strip'} data-over={over > 0 || undefined} {...rest}>
            {fits ? (
                <span aria-hidden="true" className={cx('flex items-end', fill ? 'flex-1 min-w-0' : 'shrink-0', GAP[size])}>
                    {teeth.map((t, i) => (
                        <React.Fragment key={t.key}>
                            {t.state === 'over' && i > 0 && teeth[i - 1].state !== 'over' && (
                                <span data-comb-divider="" className="block w-px self-stretch -my-1 mx-0.5 bg-line-strong" />
                            )}
                            <span
                                data-tooth={t.state}
                                className={cx(
                                    'sf-comb-tooth block origin-bottom', TOOTH_SIZE[size], fill && 'w-auto flex-1 min-w-[5px]',
                                    t.state === 'taken' ? 'bg-accent' : t.state === 'over' ? 'border border-warn sf-hatch-warn' : 'border border-line-strong bg-transparent',
                                )}
                                style={{ '--i': i } as React.CSSProperties}
                            />
                        </React.Fragment>
                    ))}
                </span>
            ) : (
                <span aria-hidden="true" className={cx('relative flex h-1.5 rounded-full bg-well overflow-hidden shrink-0', size === 'md' ? 'w-40' : 'w-28')}>
                    <span className="sf-level-fill h-full bg-accent" style={{ width: `${(Math.min(taken, cap) / span) * 100}%` }} />
                    {over > 0 && <span className="sf-level-fill h-full bg-warn" style={{ width: `${(over / span) * 100}%` }} />}
                </span>
            )}
            <span aria-hidden="true" className={cx('font-mono text-[11.5px] font-semibold tabular-nums whitespace-nowrap', over > 0 ? 'text-warn' : 'text-ink')}>{words ?? defaultWords}</span>
        </div>
    );
}

function LevelComb({
    held, level = null, words, showConditions = false, size = 'sm', max = COMB_MAX_TEETH, className = '', capacity: _capacity, fill: _fill,
    shortTone = false, scale = null, ...rest
}: CombProps) {
    const plain = typeof held === 'number';
    const byCondition: Partial<Record<CombCondition, number>> = plain ? {} : held;
    const total = plain ? count(held) : combTotal(byCondition);
    const lvl = level && level > 0 ? Math.floor(level) : null;
    const fits = combFits(total, lvl, max);
    const defaultWords = lvl !== null ? `${grouped(total)} of ${grouped(lvl)}` : `${grouped(total)} held`;
    const conditions = plain ? null : conditionWords(byCondition);
    const short = shortTone && lvl !== null && total < lvl;
    const statusHue = short ? (total === 0 ? STATUS_HUE.risk : STATUS_HUE.warn) : STATUS_HUE[levelTone(total, lvl)];
    const wordsTone = short ? (total === 0 ? STATUS_WORDS.risk : STATUS_WORDS.warn) : plain ? STATUS_WORDS[levelTone(total, lvl)] : 'text-ink';
    const label = `${typeof words === 'string' ? words : defaultWords}.${conditions ? ` ${conditions}.` : ''}${lvl !== null && total < lvl ? ` ${grouped(lvl - total)} below level.` : ''}`;

    const teeth: { key: string; hue: string }[] = [];
    if (fits) {
        if (plain || short) for (let i = 0; i < total; i++) teeth.push({ key: `held-${i}`, hue: statusHue });
        else for (const c of COMB_CONDITIONS) for (let i = 0; i < count(byCondition[c]); i++) teeth.push({ key: `${c}-${i}`, hue: TOOTH_HUE[c] });
        for (let i = total; i < (lvl ?? 0); i++) teeth.push({ key: `empty-${i}`, hue: '' });
    }
    const span = Math.max(total, lvl ?? 0, lvl === null ? count(scale ?? undefined) : 0) || 1;

    return (
        <div role="img" aria-label={label} className={cx('flex items-center gap-3 min-w-0', className)} data-fits={fits ? 'teeth' : 'strip'} {...rest}>
            {fits ? (
                <span aria-hidden="true" className={cx('flex items-end shrink-0', GAP[size])}>
                    {teeth.map((t, i) => (
                        <span
                            key={t.key}
                            data-tooth={t.hue ? 'held' : 'empty'}
                            className={cx('sf-comb-tooth block origin-bottom', TOOTH_SIZE[size], t.hue || 'border border-line-strong bg-transparent')}
                            style={{ '--i': i } as React.CSSProperties}
                        />
                    ))}
                </span>
            ) : (
                <span aria-hidden="true" className={cx('relative flex h-1.5 rounded-full bg-well overflow-hidden shrink-0', size === 'md' ? 'w-40' : 'w-28')}>
                    {plain || short ? <span className={cx('sf-level-fill h-full', statusHue)} style={{ width: `${(total / span) * 100}%` }} />
                        : COMB_CONDITIONS.filter((c) => count(byCondition[c]) > 0).map((c) => (
                            <span key={c} className={cx('sf-level-fill h-full', TOOTH_HUE[c])} style={{ width: `${(count(byCondition[c]) / span) * 100}%` }} />
                        ))}
                    {/* The level as a tick, so a line over its level reads as over (a strip is a proportion of the larger). */}
                    {lvl !== null && total > lvl && <span data-level-tick className="absolute inset-y-0 w-0.5 -ml-px bg-ink/80" style={{ left: `${(lvl / span) * 100}%` }} />}
                </span>
            )}
            <span aria-hidden="true" className="flex flex-col min-w-0 leading-tight">
                <span className={cx('font-mono text-[11.5px] font-semibold tabular-nums whitespace-nowrap', wordsTone)}>{words ?? defaultWords}</span>
                {showConditions && conditions && <span className="text-[11px] text-dim truncate">{conditions}</span>}
            </span>
        </div>
    );
}
