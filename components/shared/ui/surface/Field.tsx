import React, { createContext, ReactNode, use, useId, useMemo } from 'react';
import { cx } from './cx';

/**
 * What a Field hands to the control inside it. Read it with `useFieldControl()` from any
 * control that is not one of the three below (a date picker, a tag editor), so the
 * `<label for>` and the error line point at a real element instead of at nothing.
 */
export interface FieldControl {
    /** The control's id — the Field's `<label htmlFor>` targets it. Undefined outside a Field or under `control={false}`. */
    id: string | undefined;
    /** The id of the hint or error line, for the control's `aria-describedby`. */
    describedBy: string | undefined;
    /** True while the Field shows an `error`; the control sets `aria-invalid`. */
    invalid: boolean;
    /** Mirrors the Field's `required`; the control sets `required` + `aria-required`. */
    required: boolean;
}

const NO_FIELD: FieldControl = { id: undefined, describedBy: undefined, invalid: false, required: false };

/**
 * Module-private on purpose: the id lives in context so the Field decides it and the control
 * adopts it. The alternative — the label text inside a <label> with the control as a sibling —
 * is not an association at all: clicking the label focuses nothing and a screen reader reads
 * the input out unnamed.
 */
const FieldContext = createContext<FieldControl>(NO_FIELD);

// eslint-disable-next-line react-refresh/only-export-components -- the hook is this primitive's contract with its controls; splitting it into a second file would leave Field.tsx unable to stand alone.
export function useFieldControl(): FieldControl {
    return use(FieldContext);
}

export interface FieldProps extends Omit<React.HTMLAttributes<HTMLDivElement>, 'id'> {
    /** The visible name. Required: a placeholder is never a label. */
    label: string;
    /** One line under the control. Replaced by `error` while an error is showing. */
    hint?: ReactNode;
    /**
     * The failure, in words. Rendered with a glyph (colour is never the only carrier), announced
     * through `role="alert"`, linked to the control by `aria-describedby`, and flips the control's
     * `aria-invalid` plus the wrapper's `data-invalid`.
     */
    error?: ReactNode;
    /** Beside the label, at its right (a running count). Read with the label row, never part of the control's name. */
    aside?: ReactNode;
    /** Appends `· REQUIRED` to the label and sets `required` + `aria-required` on the control. */
    required?: boolean;
    /**
     * False when the children hold no single labelable control — an upload widget whose file
     * input is deliberately hidden, or a rich-text body. An htmlFor pointing at nothing is worse
     * than no <label>: it claims an association the page does not have. The wrapper then becomes
     * a `role="group"` named by the label text, which is the association that IS true.
     */
    control?: boolean;
    /** The CONTROL's id (defaults to `useId`), not the wrapper's. Pin it when something outside the Field must reference the control. */
    id?: string;
    className?: string;
    children: ReactNode;
}

// The MonoLabel eyebrow, at the 10.5px microlabel floor. Written out rather than composed from
// MonoLabel because the Field's tracking (0.14em) is not one of MonoLabel's sizes and cx does
// not resolve a conflict between two tracking utilities.
const LABEL = 'block font-mono font-medium text-[10.5px] tracking-[0.14em] uppercase text-faint';

/**
 * A labelled control: eyebrow label, the control, then one line of hint or error. Wrap one of
 * `TextInput` / `Select` / `TextArea` (or any control that calls `useFieldControl()`) and the
 * label, the described-by link, the invalid flag and the required flag all land on it.
 */
export default function Field({
    label,
    hint,
    error,
    aside,
    required = false,
    control = true,
    id: idProp,
    className = '',
    children,
    ...rest
}: FieldProps) {
    const generatedId = useId();
    const id = idProp ?? generatedId;
    const labelId = `${id}-label`;
    const hintId = `${id}-hint`;
    const errorId = `${id}-error`;
    const hasError = Boolean(error);
    const hasHint = Boolean(hint);
    // The error line replaces the hint, so the control is described by exactly one of them.
    const describedBy = hasError ? errorId : hasHint ? hintId : undefined;

    const value = useMemo<FieldControl>(
        () => ({ id: control ? id : undefined, describedBy, invalid: hasError, required }),
        [control, id, describedBy, hasError, required],
    );

    const text = (
        <>
            {label}
            {/* Hidden from the accessible name: the control's aria-required already says it, and "Callsign required" read twice is noise. */}
            {required && <span aria-hidden="true"> · required</span>}
        </>
    );

    return (
        <div
            className={cx('flex flex-col gap-1.5', className)}
            data-invalid={hasError ? '' : undefined}
            {...(control ? {} : { role: 'group', 'aria-labelledby': labelId, 'aria-describedby': describedBy })}
            {...rest}
        >
            {aside
                ? <div className="flex items-baseline justify-between gap-3">{labelElement(control, id, labelId, text)}<span className="shrink-0 text-[12px] text-mute">{aside}</span></div>
                : labelElement(control, id, labelId, text)}
            <FieldContext value={value}>{children}</FieldContext>
            {hasError ? (
                <div id={errorId} role="alert" className="flex items-start gap-1.5 text-[12px] text-risk">
                    <i className="fa-solid fa-circle-exclamation mt-[2px] text-[11px]" aria-hidden="true" />
                    <span>{error}</span>
                </div>
            ) : hasHint ? (
                <div id={hintId} className="text-[12px] text-mute">{hint}</div>
            ) : null}
        </div>
    );
}

function labelElement(control: boolean, id: string, labelId: string, text: ReactNode) {
    return control
        ? <label htmlFor={id} id={labelId} className={LABEL}>{text}</label>
        : <span id={labelId} className={LABEL}>{text}</span>;
}

// Focus is the text-input contract (a caret is always visible), so `focus:` rather than
// `focus-visible:`. outline-hidden zeroes the native outline; the ring carries the state.
const FOCUS = 'outline-hidden focus:border-accent-line focus:ring-3 focus:ring-accent-soft';

/**
 * The recipe every text-like control shares. Invalid comes from two sources and both paint the
 * same edge: the Field's `error` (through `aria-invalid`) and the platform's own validity once
 * the user has left the field (`user-invalid:`, never `invalid:` — nothing is red before the
 * user has touched it). Exported for a control that cannot be one of the three below but must
 * look like them (the Slider's paired number input). A template literal, not a cx() call, so
 * the react-refresh rule reads it as a constant.
 */
export const INPUT_CLASS = `bg-well border border-line rounded-lg px-3 py-[11px] text-[13px] text-ink w-full placeholder:text-mute transition-[border-color,box-shadow] duration-150 aria-invalid:border-risk/45 user-invalid:border-risk/45 disabled:opacity-50 disabled:pointer-events-none ${FOCUS}`;

/** The three aria/required hooks every control below wires the same way. */
function useAdoptedAttrs(own: {
    id?: string;
    required?: boolean;
    'aria-invalid'?: React.AriaAttributes['aria-invalid'];
    'aria-describedby'?: string;
}) {
    const field = useFieldControl();
    const required = own.required ?? field.required;
    return {
        id: own.id ?? field.id,
        required: required || undefined,
        'aria-required': required || undefined,
        'aria-invalid': own['aria-invalid'] ?? (field.invalid || undefined),
        // A caller's own description is kept alongside the Field's, not replaced by it.
        'aria-describedby': cx(field.describedBy, own['aria-describedby']) || undefined,
    };
}

/** The typing that sits inside a frame its caller draws (a tag box): the frame holds the box, the padding and the focus ring. */
export const BARE_INPUT_CLASS = `bg-transparent text-[13px] text-ink w-full placeholder:text-mute outline-hidden disabled:opacity-50 disabled:pointer-events-none`;

export type TextInputProps = React.ComponentPropsWithRef<'input'> & {
    /** Drawn inside a frame the caller draws (a tag box's typing after its tags): no box of its own. */
    bare?: boolean;
};

/**
 * A native `<input>` on the recipe. Every native prop passes through — `type`, `inputMode`,
 * `autoComplete` are mandatory at the call site, so pass-through is the point. `placeholder`
 * is accepted, but it is never the label: wrap it in a Field.
 */
export function TextInput({ className = '', id, required, type = 'text', bare = false, 'aria-invalid': ariaInvalid, 'aria-describedby': ariaDescribedBy, ...rest }: TextInputProps) {
    const adopted = useAdoptedAttrs({ id, required, 'aria-invalid': ariaInvalid, 'aria-describedby': ariaDescribedBy });
    return <input type={type} {...adopted} className={cx(bare ? BARE_INPUT_CLASS : INPUT_CLASS, className)} {...rest} />;
}

export type SelectProps = React.ComponentPropsWithRef<'select'>;

/** A native `<select>` on the recipe. Children are the `<option>`s; the platform draws the menu. */
export function Select({ className = '', id, required, 'aria-invalid': ariaInvalid, 'aria-describedby': ariaDescribedBy, children, ...rest }: SelectProps) {
    const adopted = useAdoptedAttrs({ id, required, 'aria-invalid': ariaInvalid, 'aria-describedby': ariaDescribedBy });
    return (
        <select {...adopted} className={cx(INPUT_CLASS, className)} {...rest}>
            {children}
        </select>
    );
}

export type TextAreaProps = React.ComponentPropsWithRef<'textarea'>;

/** A native `<textarea>` on the recipe that grows with its content from an 88px floor. */
export function TextArea({ className = '', id, required, 'aria-invalid': ariaInvalid, 'aria-describedby': ariaDescribedBy, ...rest }: TextAreaProps) {
    const adopted = useAdoptedAttrs({ id, required, 'aria-invalid': ariaInvalid, 'aria-describedby': ariaDescribedBy });
    return <textarea {...adopted} className={cx(INPUT_CLASS, '[field-sizing:content] min-h-[88px] resize-y', className)} {...rest} />;
}
