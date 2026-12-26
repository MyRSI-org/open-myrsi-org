import React, { useState } from 'react';
import { ActionButton, Banner, MonoLabel } from '../../shared/ui';
import { useNow } from '../../../hooks/useNow';
import { useRsiWatch } from '../../../hooks/useRsiWatch';
import type { RsiCheckResult } from '../../../services/apiService';
import { stepEyebrow } from './setup/setupTypes';
import { BioLink, CardLede, CardTitle, CodeBox, NumberedStep, StepCard, WatchStrip } from './VerifyBits';
import SectionHead from '../../shared/ui/surface/SectionHead';
import {
    EDIT_HANDLE, EXPIRED_ACTION, EXPIRED_BODY, EXPIRED_TITLE, LINKING_LABEL, OPEN_BIO_NOTE, STEP_COPY_TITLE,
    STEP_PASTE_TITLE, VERIFY_LATER, VERIFY_LATER_FAILED, VERIFY_LEDE, VERIFY_TITLE,
} from './onboardingCopy';

// =============================================================================
// VerifyStep — "Prove the handle is yours".
// =============================================================================
// Two instructions, not three, and NO Verify button: the deep link opens the bio field in a new
// tab and this page keeps looking on its own cycle (useRsiWatch). The strip under the card says
// what the last look found, in one of four honest states, and when it last looked. `found`
// runs `onFound` (the finalize) once and the wizard unmounts from under the card.
//
// The one thing the person can change here is the handle — the LINKING chip's EDIT goes back
// to the RSI HANDLE card. An expired token (the probe answers 403) is not a state of RSI: the
// watching stops and the card says to sign in again.

export interface VerifyStepProps {
    handle: string;
    /** The displayed code (the server verifies the nonce inside the token, never this string). */
    code: string;
    stepIndex: number;
    stepCount: number;
    /** One look at the profile (SessionContext.checkRsi bound to this handle). */
    check: () => Promise<RsiCheckResult>;
    /** The commit — finalize as this handle. Awaited once. */
    onFound: () => Promise<void>;
    onEditHandle: () => void;
    /** The probe refused the token: stop watching, offer a fresh sign-in. */
    expired?: boolean;
    onSignInAgain?: () => void;
    /** The first admin alone: finish now, prove the handle afterwards. */
    onLater?: () => Promise<void>;
}

export default function VerifyStep({ handle, code, stepIndex, stepCount, check, onFound, onEditHandle, expired = false, onSignInAgain, onLater }: VerifyStepProps) {
    const [leaving, setLeaving] = useState(false);
    const [refused, setRefused] = useState<string | null>(null);
    const later = async (go: () => Promise<void>) => {
        setLeaving(true);
        setRefused(null);
        try { await go(); } catch (e) { setRefused(e instanceof Error && e.message ? e.message : VERIFY_LATER_FAILED); setLeaving(false); }
    };
    const watch = useRsiWatch({ check, onFound, enabled: !expired && !leaving });
    const now = useNow(1_000).getTime();

    return (
        <StepCard aria-labelledby="verify-step-title" data-testid="verify-step">
            <div className="px-[26px] pb-[22px] pt-[26px]">
                <div className="flex flex-wrap items-center gap-3">
                    <SectionHead as="div" title={stepEyebrow(stepIndex, stepCount)} />
                    <div className="min-w-[10px] flex-1" />
                    <div className="inline-flex items-center gap-[9px] rounded-lg border border-line bg-well px-3 py-[7px]" data-testid="verify-linking">
                        <MonoLabel size="xs" tone="dim" weight="normal">{LINKING_LABEL}</MonoLabel>
                        <span className="font-mono text-[12px] font-medium text-ink">@{handle}</span>
                        <ActionButton variant="link" onClick={onEditHandle} aria-label={`Edit handle @${handle}`}>
                            <MonoLabel size="sm" tone="accent" weight="normal">{EDIT_HANDLE}</MonoLabel>
                        </ActionButton>
                    </div>
                </div>
                <CardTitle><span id="verify-step-title">{VERIFY_TITLE}</span></CardTitle>
                <CardLede>{VERIFY_LEDE}</CardLede>

                <div className="mt-[22px] flex flex-col gap-3">
                    <NumberedStep n="01" title={STEP_COPY_TITLE}>
                        <CodeBox code={code} className="mt-[10px]" />
                    </NumberedStep>
                    <NumberedStep n="02" title={STEP_PASTE_TITLE}>
                        <BioLink className="mt-[10px]" />
                        {/* 12px, not the canvas's 11.5: the law's prose floor (a sentence, not a mono microlabel). */}
                        <p className="mt-[9px] text-[12px] leading-[1.5] text-dim text-pretty" data-testid="verify-bio-note">{OPEN_BIO_NOTE}</p>
                    </NumberedStep>
                </div>

                {onLater && !expired && (
                    <div className="mt-4 flex flex-wrap items-center gap-3">
                        <ActionButton variant="link" className="max-md:min-h-11" loading={leaving} onClick={() => { void later(onLater); }}>{VERIFY_LATER}</ActionButton>
                        {refused && <p role="alert" className="text-[12px] text-risk">{refused}</p>}
                    </div>
                )}
                {expired && (
                    <Banner
                        tone="risk"
                        variant="boxed"
                        className="mt-5"
                        icon={<i className="fa-solid fa-hourglass-end text-sm" aria-hidden="true" />}
                        title={EXPIRED_TITLE}
                        action={onSignInAgain && (
                            <ActionButton variant="link" onClick={onSignInAgain}>{EXPIRED_ACTION}</ActionButton>
                        )}
                        data-testid="verify-expired"
                    >
                        {EXPIRED_BODY}
                    </Banner>
                )}
            </div>

            {!expired && <WatchStrip watch={watch} handle={handle} now={now} />}
        </StepCard>
    );
}
