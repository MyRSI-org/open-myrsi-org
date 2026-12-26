import React, { ReactNode, useId } from 'react';
import { TextInput } from './Field';
import MonoLabel from './MonoLabel';
import { cx } from './cx';
import type { TypedPhrase } from './typedPhrase';

/**
 * The typed-phrase confirm's field (the phrase is typed, because a checkbox can be clicked without reading). One part for
 * every destructive act confirmed this way: the account page's delete and the wall's, the console's ban and purge, the
 * portal's ceremonies. The state is `useTypedPhrase` (`typedPhrase.ts`): the site's own button reads `state.armed` and runs
 * through `state.act`.
 *
 * The label is the site's words ("Type the handle to confirm"); without one it is "Type <phrase> to confirm" with the phrase
 * in the risk tone, drawn as it must be typed (never in the label's capitals). `mark` draws a tick once a phrase the reader composes (a name, a handle) matches, with its word for a
 * screen reader. The field waits while the act runs.
 */
export interface TypedPhraseFieldProps {
    state: TypedPhrase;
    /** The words above the field. Default: "Type <phrase> to confirm". */
    label?: ReactNode;
    /** The input's id (a label or a test outside may name it). */
    id?: string;
    disabled?: boolean;
    /** One line under the field. */
    hint?: ReactNode;
    /** A tick once the phrase matches, for a phrase the reader composes (a name or a handle). */
    mark?: boolean;
    /** Words at the field's right in place of the tick ("3 characters left"), read with the field. */
    trail?: ReactNode;
    required?: boolean;
    placeholder?: string;
    autoFocus?: boolean;
    /** Capitals for a phrase in capitals (a phone keyboard starts there). */
    capitals?: boolean;
    className?: string;
    inputClassName?: string;
    'data-testid'?: string;
    /** The input's own test id (a test that types into it). */
    inputTestId?: string;
    /** A number to type ("Type 4 to confirm"): the phone's number pad. */
    numeric?: boolean;
    /** Enter in the field runs the act (a field outside a form). */
    onEnter?: () => void;
}

export default function TypedPhraseField({
    state, label, id, disabled = false, hint, mark = false, trail, required, placeholder, autoFocus, capitals = false, className, inputClassName,
    'data-testid': testId, inputTestId, numeric = false, onEnter,
}: TypedPhraseFieldProps) {
    const autoId = useId();
    const fieldId = id ?? `${autoId}-phrase`;
    const stateId = `${fieldId}-state`;
    const hintId = `${fieldId}-hint`;
    const marked = mark || trail != null;
    const describedBy = [marked ? stateId : null, hint ? hintId : null].filter(Boolean).join(' ') || undefined;
    return (
        <div className={cx('flex flex-col gap-1.5', className)} data-typed-phrase="" data-armed={state.armed ? '' : undefined} data-testid={testId}>
            <label htmlFor={fieldId}>
                <MonoLabel size="xs" tone="faint">
                    {label ?? <>{'Type '}<span className="text-risk font-bold normal-case">{state.phrase}</span>{' to confirm'}</>}
                </MonoLabel>
            </label>
            <div className="relative">
                <TextInput
                    id={fieldId}
                    value={state.value}
                    onChange={(e) => state.setValue(e.target.value)}
                    autoComplete="off"
                    spellCheck={false}
                    autoCapitalize={capitals ? 'characters' : 'off'}
                    autoFocus={autoFocus}
                    placeholder={placeholder}
                    required={required}
                    disabled={disabled || state.running}
                    aria-describedby={describedBy}
                    className={cx('font-mono', trail != null ? 'pr-36' : mark && 'pr-10', inputClassName)}
                    data-testid={inputTestId}
                    inputMode={numeric ? 'numeric' : undefined}
                    onKeyDown={onEnter ? (e) => { if (e.key === 'Enter') { e.preventDefault(); onEnter(); } } : undefined}
                />
                {trail != null && (
                    <span id={stateId} className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 font-mono text-[11px] text-faint">{trail}</span>
                )}
                {mark && trail == null && (
                    <span id={stateId} className="absolute right-3 top-1/2 -translate-y-1/2 text-[13px]">
                        {state.armed
                            ? <><i className="fa-solid fa-circle-check text-ok" aria-hidden="true" /><span className="sr-only">Matches</span></>
                            : <span className="sr-only">Not yet</span>}
                    </span>
                )}
            </div>
            {hint && <p id={hintId} className="text-[12px] leading-[1.5] text-faint">{hint}</p>}
        </div>
    );
}
