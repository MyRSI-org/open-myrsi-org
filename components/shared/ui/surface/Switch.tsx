import React, { ReactNode, useCallback, useId } from 'react';
import { cx } from './cx';

export interface SwitchProps extends Omit<React.HTMLAttributes<HTMLLabelElement>, 'onChange' | 'id'> {
    /** The setting's name. It names the switch (`aria-labelledby`); a switch never ships unlabelled. */
    label: string;
    /** One line under the label: what the setting covers ("Applies to cases you own."). */
    hint?: ReactNode;
    checked: boolean;
    /** Called with the value the user asked for. The caller owns the state; nothing is toggled locally. */
    onChange: (next: boolean) => void;
    /**
     * Greys the row and blocks the button. For a state the user can fix (a dependency is
     * off, a request is in flight). NOT for permission gating: a switch a user may not flip
     * is not rendered at all — that is the caller's job (Baseline: "hide, don't disable"),
     * because a greyed switch still tells them the setting exists.
     */
    disabled?: boolean;
    /**
     * What happens the moment it flips — the Baseline: "a switch takes effect immediately
     * and says so". Rendered under the hint and read out as part of the description.
     */
    consequence?: ReactNode;
    /** Id of the switch button (the labelled control). Generated when omitted. */
    id?: string;
    /**
     * `row` (the default) centres the track on the text beside it — a one- or two-line switch.
     * `title` is Admin 1m's settings row (the compact Setting): the label is the row's title
     * (13.5px, semibold), the track hangs level with the title's capitals (1m's offset), and the
     * lines under it start under the title rather than beside the track's middle, at 1m's pitch.
     * Below 768px the row keeps its 44px touch height; from there up it is as tall as its text.
     */
    layout?: 'row' | 'title';
    /**
     * Marks drawn after the label on its line — a state chip ("ON · IN USE", Admin 1m). It sits
     * inside the <label>, so it must be inert: never a link or a button (interactive content
     * cannot live in a label, and a tap on it flips the switch). Not part of the switch's name.
     */
    aside?: ReactNode;
    /** Title layout only: `head` draws the title one step up (15px), for the parent row of a family (Logistics 1m). */
    titleSize?: 'row' | 'head';
    /**
     * Ids of lines OUTSIDE this row that also describe the switch, read after the hint and the
     * consequence (a compact Setting's consequence line, which sits under its own links).
     */
    describedBy?: string;
    /**
     * The hue it takes when on: the accent (default), or `risk` for a switch whose ON state is the restrictive one
     * (2e: a marker that "blocks sharing" is drawn rose while it does). The label carries the state with it — rose while
     * on, quiet while off, as 2e draws it — so the words read as true only while they are, never on colour alone.
     */
    tone?: 'accent' | 'risk';
    /**
     * The switch's name when the visible label alone would be ambiguous in a list (every marker's switch reads "blocks
     * sharing"): it replaces the label as the accessible name, so it must contain the visible words.
     */
    accessibleName?: string;
    className?: string;
}

// outline-hidden zeroes --tw-outline-style, so the ring must restore it with outline-solid.
const FOCUS = 'outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-line';

// 40×22 track, border-box, so the 1px border is always present (transparent when on) and the
// thumb never shifts between states. Padding box = 38×20; an 18px thumb inset 1px travels 18px.
const TRACK = 'relative inline-block flex-none w-10 h-[22px] rounded-full border transition-[background-color,border-color] duration-150';
const TRACK_ON = 'bg-accent border-transparent';
const TRACK_ON_RISK = 'bg-risk border-transparent';
const TRACK_OFF = 'bg-well border-line';
const THUMB = 'absolute top-[1px] left-[1px] size-[18px] rounded-full transition-[background-color,transform] duration-150';
const THUMB_ON = 'bg-on-accent translate-x-[18px]';
const THUMB_OFF = 'bg-ink-2 translate-x-0';

/**
 * The kit's switch: `role="switch"` + `aria-checked` on a `<button type="button">`
 * track, inside a 44px touch row that is the `<label>` — so a tap anywhere on the row
 * flips it.
 *
 * A switch takes effect immediately and says so — no Save button in the same box; tell the
 * user what just happened through `consequence`. If the change needs confirming it is a
 * checkbox in a form, not a switch.
 *
 * Space and Enter toggle. Disabled is for a fixable state only; a switch the user may not
 * flip is rendered OUT by the caller, never greyed.
 *
 * `layout="title"`, `aside` and `describedBy` are the compact Setting's: left out, the row
 * renders exactly as it always has.
 */
export default function Switch({
    label,
    hint,
    checked,
    onChange,
    disabled = false,
    consequence,
    id: idProp,
    layout = 'row',
    aside,
    titleSize = 'row',
    describedBy: describedByProp,
    tone = 'accent',
    accessibleName,
    className = '',
    ...rest
}: SwitchProps) {
    const generatedId = useId();
    const id = idProp ?? generatedId;
    const labelId = `${id}-label`;
    const hintId = `${id}-hint`;
    const consequenceId = `${id}-consequence`;
    // The name is the label alone; hint + consequence (and any lines outside the row) are the
    // description. Without aria-labelledby the wrapping <label> would name the button with all of them.
    const describedBy = [hint != null && hintId, consequence != null && consequenceId, describedByProp].filter(Boolean).join(' ') || undefined;
    const titled = layout === 'title';
    // A risk switch (2e) carries its state in the label's hue: rose while on, quiet while off. Left out, the label is as it was.
    const labelHue = tone === 'risk' ? cx('transition-[color] duration-150', checked ? 'text-risk' : 'text-mute') : 'text-ink';
    const labelText = (
        <span
            id={labelId}
            className={cx(titled ? (titleSize === 'head' ? 'text-[15px] leading-[1.25] font-semibold' : 'text-[13.5px] leading-[1.3] font-semibold') : 'text-[13px] leading-[1.2]', labelHue)}
        >
            {label}
        </span>
    );

    const toggle = useCallback(() => {
        if (disabled) return;
        onChange(!checked);
    }, [disabled, onChange, checked]);

    const onKeyDown = useCallback((e: React.KeyboardEvent<HTMLButtonElement>) => {
        if (e.key !== ' ' && e.key !== 'Enter') return;
        // Both keys are handled here rather than left to the button's native activation so
        // they are one deterministic path: browsers fire Space on keyup and Enter on keydown
        // (and jsdom fires neither). preventDefault cancels that native activation, so a real
        // browser never sees a second toggle — and a held Space never scrolls the page.
        e.preventDefault();
        // A held key auto-repeats keydown; a setting must not flap while a finger rests on it.
        if (e.repeat) return;
        toggle();
    }, [toggle]);

    return (
        <label
            htmlFor={id}
            className={cx(
                // The title layout sits the track on the title's line; a phone keeps the 44px touch row.
                titled ? 'flex items-start gap-3 min-h-11 md:min-h-0 cursor-pointer select-none' : 'flex items-center gap-3 min-h-11 cursor-pointer select-none',
                disabled && 'opacity-50 pointer-events-none',
                className,
            )}
            {...rest}
        >
            <button
                type="button"
                role="switch"
                id={id}
                aria-checked={checked}
                aria-labelledby={accessibleName ? undefined : labelId}
                aria-label={accessibleName}
                aria-describedby={describedBy}
                disabled={disabled}
                aria-disabled={disabled || undefined}
                onClick={toggle}
                onKeyDown={onKeyDown}
                // Titled (1m): the track hangs 2px under the title line's top, so it reads level with the name's
                // capitals and the lines under the title keep 1m's pitch (the title line is the text's own height).
                className={cx(TRACK, checked ? (tone === 'risk' ? TRACK_ON_RISK : TRACK_ON) : TRACK_OFF, FOCUS, titled && 'mt-0.5')}
            >
                <span aria-hidden="true" className={cx(THUMB, checked ? THUMB_ON : THUMB_OFF)} />
            </button>
            <span className={titled ? 'min-w-0 flex-1 flex flex-col gap-1.5' : 'min-w-0 flex flex-col gap-[3px]'}>
                {titled || aside != null ? (
                    <span className={titled ? 'flex flex-wrap items-center gap-x-2.5 gap-y-1' : 'flex flex-wrap items-center gap-x-2 gap-y-1'}>
                        {labelText}
                        {aside}
                    </span>
                ) : labelText}
                {hint != null && (
                    <span id={hintId} className={titled ? 'text-[12px] leading-[1.5] text-mute' : 'text-[12px] leading-[1.4] text-mute'}>{hint}</span>
                )}
                {consequence != null && (
                    // 12px, not the recipe's 11.5px: the law's prose floor (≥ 12px; only mono
                    // microlabels go under) is non-negotiable and this line is a sentence.
                    <span id={consequenceId} className="text-[12px] leading-[1.4] text-faint">{consequence}</span>
                )}
            </span>
        </label>
    );
}
