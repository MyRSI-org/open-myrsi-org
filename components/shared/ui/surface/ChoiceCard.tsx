import React, { ReactNode, useId } from 'react';
import { cx } from './cx';

/**
 * One choice out of a few, each with a sentence that says what it means; a radio group drawn as cards (`card`; title,
 * sentence, a muted consequence line, an optional badge) or as chips (`chip`; the deposit's "what is it for"). Fleet
 * reuses it for a choice of hull and readiness.
 *
 * It IS a native radio group (a `fieldset` of `input type=radio`), so arrows move the choice, Tab leaves the group and
 * a form submits it; the card is drawn from the same controlled value (`data-checked`), focus from the input (`:has()`).
 * `value: null` is "nothing chosen yet". A choice the reader may not take is left out (hidden, never greyed).
 */
export interface ChoiceOption<K extends string = string> {
    value: K;
    title: ReactNode;
    /** What the choice means, one sentence. Cards only. */
    sentence?: ReactNode;
    /** What follows from it, muted, under the sentence. Cards only. */
    consequence?: ReactNode;
    /** A word on the card's corner ("Today"). Cards only. */
    badge?: ReactNode;
    /** Font Awesome fragment before the title. */
    icon?: string;
    /** A dashed outline for the choice that is "none of these" ("Somewhere else"). Chips only. */
    dashed?: boolean;
    /**
     * A drawing above the title, the card's main picture (decorative; the words say it all). House cards only. Such a card
     * draws no radio dot (the accent border and wash say which is chosen, and the input is still a radio), and its
     * consequence reads as a mono footnote under a rule.
     */
    art?: ReactNode;
}

export interface ChoiceCardProps<K extends string = string> {
    /** The radio group's name (one per form). */
    name: string;
    /** The group's question, read as the fieldset's legend. Visible unless `hideLegend`. */
    legend: string;
    hideLegend?: boolean;
    /** `heading` (default) a question in sentence case; `label` the Field eyebrow (mono, upper case), inside a form. */
    legendStyle?: 'heading' | 'label';
    options: readonly ChoiceOption<K>[];
    value: K | null;
    onChange: (value: K) => void;
    variant?: 'card' | 'chip';
    /** Cards per row at full width (they wrap to one under 640px). Default 2. */
    columns?: 1 | 2 | 3 | 4;
    required?: boolean;
    /**
     * `compact` cards are a tile; the icon over the title, no radio dot (the accent border and wash say which is
     * chosen, and the input is still a radio), two to a row on a phone. `row` is one line per choice, a radio dot, the
     * title and its badge at the right edge, one column; no sentence or consequence.
     */
    density?: 'house' | 'compact' | 'row';
    /**
     * Chips are mono capitals by default (a kind, a state); `sentence` draws them in the body face at 13px for proper
     * names (a place), so "Area18 · Hangar A" reads as written and fits a row. Chips only.
     */
    chipCase?: 'mono' | 'sentence';
    className?: string;
}

const COLUMNS: Record<1 | 2 | 3 | 4, string> = {
    1: 'grid-cols-1',
    2: 'grid-cols-1 sm:grid-cols-2',
    3: 'grid-cols-1 sm:grid-cols-3',
    4: 'grid-cols-1 sm:grid-cols-2 lg:grid-cols-4',
};

const FOCUS_WITHIN = 'has-[:focus-visible]:outline-solid has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-accent-line';

export default function ChoiceCard<K extends string = string>({
    name, legend, hideLegend = false, legendStyle = 'heading', options, value, onChange, variant = 'card', columns = 2, required = false, density = 'house', chipCase = 'mono', className = '',
}: ChoiceCardProps<K>) {
    const groupId = useId();
    const chip = variant === 'chip';
    const compact = !chip && density === 'compact';
    const row = !chip && density === 'row';
    return (
        <fieldset className={cx('min-w-0 border-0 p-0', className)} data-choice-card={variant}>
            <legend className={hideLegend ? 'sr-only' : legendStyle === 'label' ? 'mb-2 font-mono text-[10.5px] font-medium uppercase tracking-[0.14em] text-faint' : 'mb-2.5 text-[13px] font-semibold text-ink'}>{legend}</legend>
            <div className={chip ? 'flex flex-wrap gap-2' : row ? 'grid grid-cols-1 gap-1.5' : cx('grid gap-3', compact && columns === 4 ? 'grid-cols-2 sm:grid-cols-4' : COLUMNS[columns])}>
                {options.map((o) => {
                    const id = `${groupId}-${o.value}`;
                    const checked = value === o.value;
                    const input = (
                        <input
                            id={id}
                            type="radio"
                            name={name}
                            value={o.value}
                            checked={checked}
                            required={required}
                            onChange={() => onChange(o.value)}
                            className="sr-only"
                        />
                    );
                    if (chip) {
                        return (
                            <label
                                key={o.value}
                                htmlFor={id}
                                data-choice={o.value}
                                data-checked={checked || undefined}
                                className={cx(
                                    'cursor-pointer select-none inline-flex items-center gap-1.5 rounded-md border px-3 py-2',
                                    chipCase === 'sentence' ? 'text-[13px] font-medium' : 'font-mono text-[11px] font-semibold uppercase tracking-[0.1em]',
                                    'transition-[color,background-color,border-color,transform] duration-150 active:scale-[0.97] max-md:min-h-11',
                                    'border-line-strong text-ink-2 hover:border-accent-line hover:text-ink',
                                    o.dashed && 'border-dashed',
                                    'data-checked:border-accent data-checked:bg-accent data-checked:text-on-accent',
                                    FOCUS_WITHIN,
                                )}
                            >
                                {input}
                                {o.icon && <i className={cx('fa-solid text-[10px]', o.icon)} aria-hidden="true" />}
                                {o.title}
                            </label>
                        );
                    }
                    if (row) {
                        return (
                            <label
                                key={o.value}
                                htmlFor={id}
                                data-choice={o.value}
                                data-checked={checked || undefined}
                                className={cx(
                                    'group/choice flex cursor-pointer select-none items-center gap-2.5 rounded-lg border px-3 py-2 transition-[border-color,background-color] duration-150 max-md:min-h-11',
                                    'border-line bg-panel-2 hover:border-line-strong',
                                    'data-checked:border-accent data-checked:bg-accent-soft',
                                    FOCUS_WITHIN,
                                )}
                            >
                                {input}
                                <span aria-hidden="true" className="inline-flex size-[14px] flex-none items-center justify-center rounded-full border border-line-strong group-data-checked/choice:border-accent">
                                    <span className="size-1.5 rounded-full bg-accent opacity-0 transition-opacity duration-150 group-data-checked/choice:opacity-100" />
                                </span>
                                {o.icon && <i className={cx('fa-solid text-[11px] text-accent', o.icon)} aria-hidden="true" />}
                                <span className="min-w-0 flex-1 text-[13px] font-semibold leading-[1.35] text-ink">{o.title}</span>
                                {o.badge != null && (
                                    <span className="flex-none font-mono text-[9.5px] font-semibold uppercase tracking-[0.12em] text-faint group-data-checked/choice:text-accent">{o.badge}</span>
                                )}
                            </label>
                        );
                    }
                    const art = !compact && o.art != null;
                    const words = (
                        <>
                            <span className={cx('flex font-semibold text-ink', compact ? 'flex-col items-start gap-1.5 text-[13.5px]' : 'items-center gap-2 text-[14px]')}>
                                {o.icon && <i className={cx('fa-solid text-accent', compact ? 'text-[13px] opacity-70 group-data-checked/choice:opacity-100' : 'text-[12px]', o.icon)} aria-hidden="true" />}
                                {o.title}
                                {o.badge != null && (
                                    <span className="rounded-full border border-accent-line px-2 py-0.5 font-mono text-[9.5px] font-semibold uppercase tracking-[0.12em] text-accent">{o.badge}</span>
                                )}
                            </span>
                            {o.sentence != null && <span className="mt-1.5 block text-[12.5px] leading-[1.5] text-ink-2">{o.sentence}</span>}
                            {o.consequence != null && (art ? (
                                <span className="mt-auto block pt-3">
                                    <span className="block border-t border-line-2 pt-2.5 font-mono text-[10px] uppercase leading-[1.45] tracking-[0.1em] text-faint">{o.consequence}</span>
                                </span>
                            ) : (
                                <span className="mt-2 block text-[12px] leading-[1.45] text-mute">{o.consequence}</span>
                            ))}
                        </>
                    );
                    if (art) {
                        return (
                            <label
                                key={o.value}
                                htmlFor={id}
                                data-choice={o.value}
                                data-checked={checked || undefined}
                                className={cx(
                                    'sf-enter group/choice relative flex cursor-pointer select-none flex-col overflow-hidden rounded-xl border transition-[border-color,background-color,box-shadow,transform] duration-150',
                                    'border-line bg-panel-2 hover:border-line-strong',
                                    'data-checked:border-accent data-checked:bg-accent-soft data-checked:shadow-[inset_0_0_0_1px_var(--sf-accent)]',
                                    FOCUS_WITHIN,
                                )}
                            >
                                {input}
                                <span aria-hidden="true" className="block border-b border-line-2 bg-well px-4 py-3.5">{o.art}</span>
                                <span className="flex flex-1 flex-col p-4">{words}</span>
                            </label>
                        );
                    }
                    return (
                        <label
                            key={o.value}
                            htmlFor={id}
                            data-choice={o.value}
                            data-checked={checked || undefined}
                            className={cx(
                                'sf-enter group/choice relative cursor-pointer select-none rounded-xl border transition-[border-color,background-color,box-shadow,transform] duration-150',
                                compact ? 'px-3.5 py-3 active:scale-[0.98]' : 'p-4 pr-10',
                                'border-line bg-panel-2 hover:border-line-strong',
                                'data-checked:border-accent data-checked:bg-accent-soft data-checked:shadow-[inset_0_0_0_1px_var(--sf-accent)]',
                                FOCUS_WITHIN,
                            )}
                        >
                            {input}
                            {!compact && <span aria-hidden="true" className="absolute right-4 top-4 inline-flex size-[18px] items-center justify-center rounded-full border border-line-strong group-data-checked/choice:border-accent">
                                <span className="size-2 rounded-full bg-accent opacity-0 scale-50 transition-[opacity,transform] duration-150 group-data-checked/choice:opacity-100 group-data-checked/choice:scale-100" />
                            </span>}
                            {words}
                        </label>
                    );
                })}
            </div>
        </fieldset>
    );
}

export interface CheckCardsProps<K extends string = string> {
    /** The checkbox group's name. */
    name: string;
    /** The group's question, read as the fieldset's legend. */
    legend: string;
    hideLegend?: boolean;
    legendStyle?: 'heading' | 'label';
    /** The cards; `sentence` and `consequence` read as on ChoiceCard. */
    options: readonly ChoiceOption<K>[];
    /** The values checked. A value outside `options` is the caller's to keep. */
    value: readonly K[];
    onToggle: (value: K) => void;
    columns?: 1 | 2 | 3 | 4;
    /** The failure, in words: announced, linked to the group, and the cards' frame turns risk. */
    error?: ReactNode;
    /** `row` (Intelligence 1f, the caveats): one line per choice, the box, the title and its sentence beside it, one column. */
    density?: 'house' | 'row';
    className?: string;
}

/**
 * v16 (Broadcasts, the notice composer's "Who sees it") — SEVERAL choices drawn as ChoiceCard's cards: a native
 * checkbox group (a `fieldset` of `input type=checkbox`), the box drawn from the same controlled value. Space toggles,
 * Tab moves between them. A choice the reader may not take is left out (hidden, never greyed).
 */
export function CheckCards<K extends string = string>({
    name, legend, hideLegend = false, legendStyle = 'heading', options, value, onToggle, columns = 2, error, density = 'house', className = '',
}: CheckCardsProps<K>) {
    const row = density === 'row';
    const groupId = useId();
    const errorId = `${groupId}-error`;
    return (
        <fieldset className={cx('min-w-0 border-0 p-0', className)} data-check-cards="" aria-describedby={error ? errorId : undefined} aria-invalid={error ? true : undefined}>
            <legend className={hideLegend ? 'sr-only' : legendStyle === 'label' ? 'mb-2 font-mono text-[10.5px] font-medium uppercase tracking-[0.14em] text-faint' : 'mb-2.5 text-[13px] font-semibold text-ink'}>{legend}</legend>
            <div className={row ? 'grid grid-cols-1 gap-1.5' : cx('grid gap-3', COLUMNS[columns])}>
                {options.map((o) => {
                    const id = `${groupId}-${o.value}`;
                    const checked = value.includes(o.value);
                    if (row) {
                        return (
                            <label
                                key={o.value}
                                htmlFor={id}
                                data-choice={o.value}
                                data-checked={checked || undefined}
                                className={cx(
                                    'group/choice flex cursor-pointer select-none items-center gap-2.5 rounded-lg border px-3 py-2 transition-[border-color,background-color] duration-150 max-md:min-h-11',
                                    error ? 'border-risk/45 bg-panel-2' : 'border-line bg-panel-2 hover:border-line-strong',
                                    'data-checked:border-accent data-checked:bg-accent-soft',
                                    FOCUS_WITHIN,
                                )}
                            >
                                <input id={id} type="checkbox" name={name} value={o.value} checked={checked} onChange={() => onToggle(o.value)} className="sr-only" />
                                <span aria-hidden="true" className="inline-flex size-[14px] flex-none items-center justify-center rounded-[4px] border border-line-strong bg-well text-on-accent transition-[background-color,border-color] duration-150 group-data-checked/choice:border-accent group-data-checked/choice:bg-accent">
                                    <i className="fa-solid fa-check text-[8px] opacity-0 group-data-checked/choice:opacity-100" />
                                </span>
                                <span className="w-16 flex-none truncate font-mono text-[12px] font-bold text-ink">{o.title}</span>
                                {o.sentence != null && <span className="min-w-0 flex-1 text-[12px] leading-[1.35] text-mute">{o.sentence}</span>}
                            </label>
                        );
                    }
                    return (
                        <label
                            key={o.value}
                            htmlFor={id}
                            data-choice={o.value}
                            data-checked={checked || undefined}
                            className={cx(
                                'group/choice relative flex cursor-pointer select-none items-start gap-3 rounded-xl border px-4 py-3.5 transition-[border-color,background-color,box-shadow] duration-150',
                                error ? 'border-risk/45 bg-panel-2' : 'border-line bg-panel-2 hover:border-line-strong',
                                'data-checked:border-accent data-checked:bg-accent-soft data-checked:shadow-[inset_0_0_0_1px_var(--sf-accent)]',
                                FOCUS_WITHIN,
                            )}
                        >
                            <input id={id} type="checkbox" name={name} value={o.value} checked={checked} onChange={() => onToggle(o.value)} className="sr-only" />
                            <span aria-hidden="true" className="mt-px inline-flex size-[18px] flex-none items-center justify-center rounded-[5px] border border-line-strong bg-well text-on-accent transition-[background-color,border-color] duration-150 group-data-checked/choice:border-accent group-data-checked/choice:bg-accent">
                                <i className="fa-solid fa-check text-[10px] opacity-0 group-data-checked/choice:opacity-100" />
                            </span>
                            <span className="min-w-0">
                                <span className="flex items-center gap-2 text-[14px] font-semibold text-ink">
                                    {o.icon && <i className={cx('fa-solid text-[12px] text-accent', o.icon)} aria-hidden="true" />}
                                    {o.title}
                                </span>
                                {o.sentence != null && <span className="mt-1 block text-[12.5px] leading-[1.45] text-mute">{o.sentence}</span>}
                                {o.consequence != null && <span className="mt-1 block text-[12px] leading-[1.45] text-mute">{o.consequence}</span>}
                            </span>
                        </label>
                    );
                })}
            </div>
            {error ? (
                <div id={errorId} role="alert" className="mt-2 flex items-start gap-1.5 text-[12px] text-risk">
                    <i className="fa-solid fa-circle-exclamation mt-[2px] text-[11px]" aria-hidden="true" />
                    <span>{error}</span>
                </div>
            ) : null}
        </fieldset>
    );
}
