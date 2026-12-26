import React, { useState } from 'react';
import { ActionButton, Field, MonoLabel, useFieldControl } from '../../shared/ui';
import { cx } from '../../shared/ui/surface/cx';
import { isValidRsiHandle, normaliseHandleInput } from '../../../lib/rsiHandle';
import { stepEyebrow } from './setup/setupTypes';
import { CardFoot, CardLede, CardTitle, StepCard } from './VerifyBits';
import SectionHead from '../../shared/ui/surface/SectionHead';
import {
    HANDLE_CONTINUE, HANDLE_FOOT, HANDLE_INFO, HANDLE_INVALID, HANDLE_LABEL, HANDLE_TITLE, handleLede,
} from './onboardingCopy';

// =============================================================================
// HandleStep — "What's your RSI handle?".
// =============================================================================
// The copy says what a handle IS instead of calling it identity anchoring. The `@` sits inside
// the box (the pass), so the control is a bespoke composition that adopts the Field's id
// through useFieldControl() — the same contract LocationInput uses — rather than a TextInput
// fighting its own padding. The shape check is the server's regex (lib/rsiHandle), so CONTINUE
// is greyed for exactly what the server would refuse; nothing is saved here — the handle rides
// to VERIFY and is written only by finalize.

export interface HandleStepProps {
    orgName: string;
    /** A handle typed before (EDIT from VERIFY, or a reload). */
    initialHandle?: string;
    stepIndex: number;
    stepCount: number;
    onContinue: (handle: string) => void;
}

const BOX = 'flex items-center overflow-hidden rounded-[11px] border border-line-strong bg-well transition-[border-color,box-shadow] duration-150 focus-within:border-accent-line focus-within:ring-3 focus-within:ring-accent-soft';
const BOX_INVALID = 'border-risk/45';

function HandleInput({ value, onChange, invalid }: { value: string; onChange: (next: string) => void; invalid: boolean }) {
    const field = useFieldControl();
    return (
        <div className={cx(BOX, invalid && BOX_INVALID)}>
            <span aria-hidden="true" className="pl-4 pr-1 font-mono text-[15px] leading-none text-dim">@</span>
            <input
                id={field.id}
                type="text"
                inputMode="text"
                autoComplete="off"
                autoCapitalize="off"
                spellCheck={false}
                maxLength={80}
                value={value}
                onChange={(e) => onChange(e.target.value)}
                aria-invalid={invalid || undefined}
                aria-describedby={field.describedBy}
                required={field.required || undefined}
                className="min-w-0 flex-1 bg-transparent py-4 pl-0.5 pr-4 font-mono text-[15px] font-medium text-ink outline-hidden placeholder:text-mute"
                placeholder="YourHandle"
                data-testid="handle-input"
            />
        </div>
    );
}

export default function HandleStep({ orgName, initialHandle = '', stepIndex, stepCount, onContinue }: HandleStepProps) {
    const [raw, setRaw] = useState(initialHandle);
    const handle = normaliseHandleInput(raw);
    const valid = isValidRsiHandle(handle);
    // Nothing is red before the person has typed; an empty box is incomplete, not wrong.
    const invalid = raw.trim().length > 0 && !valid;

    const submit = (e: React.FormEvent<HTMLFormElement>) => {
        e.preventDefault();
        if (valid) onContinue(handle);
    };

    return (
        <StepCard aria-labelledby="handle-step-title" data-testid="handle-step">
            <form onSubmit={submit} noValidate className="px-[26px] pb-6 pt-[26px]">
                <SectionHead as="div" title={stepEyebrow(stepIndex, stepCount)} />
                <CardTitle><span id="handle-step-title">{HANDLE_TITLE}</span></CardTitle>
                <CardLede>{handleLede(orgName)}</CardLede>

                <Field
                    label={HANDLE_LABEL}
                    required
                    className="mt-[22px]"
                    error={invalid ? HANDLE_INVALID : undefined}
                    hint={(
                        <span className="flex items-start gap-2">
                            <i className="fa-solid fa-circle-info mt-[3px] text-[10px] text-dim" aria-hidden="true" />
                            <span className="text-pretty">{HANDLE_INFO}</span>
                        </span>
                    )}
                >
                    <HandleInput value={raw} onChange={setRaw} invalid={invalid} />
                </Field>

                <div className="mt-6 flex items-center gap-3">
                    <ActionButton
                        type="submit"
                        variant="primary"
                        disabled={!valid}
                        trailing={<i className="fa-solid fa-arrow-right text-[11px]" />}
                        className="flex-1 uppercase tracking-[0.1em]"
                    >
                        {HANDLE_CONTINUE}
                    </ActionButton>
                </div>
            </form>
            <CardFoot>
                <i className="fa-solid fa-lock text-[10px] text-dim" aria-hidden="true" />
                <MonoLabel size="sm" tone="dim" weight="normal" className="tracking-[0.08em]">{HANDLE_FOOT}</MonoLabel>
            </CardFoot>
        </StepCard>
    );
}
