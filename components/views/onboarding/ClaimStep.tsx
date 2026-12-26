import React, { useState } from 'react';
import { ActionButton, Banner, Field, MonoLabel, useFieldControl } from '../../shared/ui';
import { DiscordButton } from '../../public/SignInCard';
import { stepEyebrow } from './setup/setupTypes';
import { CardFoot, CardLede, CardTitle, StepCard } from './VerifyBits';
import SectionHead from '../../shared/ui/surface/SectionHead';
import {
    CLAIM_CASE, CLAIM_CODE_LABEL, CLAIM_CODE_PLACEHOLDER, CLAIM_EMPTY, CLAIM_EXPIRED_BODY, CLAIM_FAILED_FALLBACK,
    CLAIM_FAILED_TITLE, CLAIM_FOOT_META, CLAIM_FOOT_TITLE, CLAIM_NO_DISCORD_BODY, CLAIM_NO_DISCORD_TITLE, CLAIM_ORG,
    CLAIM_REFUSED_TITLE, CLAIM_SIGN_IN_BODY, CLAIM_SIGN_IN_BUTTON, CLAIM_SIGN_IN_TITLE, CLAIM_TITLE, CLAIM_WHO_FIXES,
    type ClaimAttempts, claimAttemptsWord, claimLede, EXPIRED_ACTION, EXPIRED_TITLE,
} from './onboardingCopy';

// =============================================================================
// ClaimStep — "Claim this org". STEP 1 OF 6, on PLATFORM tokens: the unclaimed org has no
// colour yet, and that is the signal setup isn't finished.
// =============================================================================
// Three phases in one card:
//   1. no identity yet — the Discord button ("Sign in with Discord to enter the code"), or the
//      honest banner when the org's Discord app isn't set up (no hardcoded client id anywhere);
//   2. an identity — the SETUP CODE field, the facts row (CASE-INSENSITIVE · the attempts rule,
//      then the SERVER's count after a miss — the card never counts on its own), CLAIM ORG; the
//      foot says which Discord app signed them in and where its keys live;
//   3. claimed — `onClaimed` and the wizard moves the rail on.
// A refusal is DATA, never a throw: `invalid` turns the attempts line risk and says so; every
// other refusal is the server's sentence in a warn banner, and the code's own outcomes (expired /
// used, `ownerFixes`) add who fixes it: the org owner, in the server settings.
// A refusal that is not the code's (the Admin role missing or bare names its own fixer) is drawn alone.
// Two things are NOT code outcomes and never wear that sentence: the session dying (`expired` — the rsiCodeToken behind
// the claim was refused, so the card offers a fresh sign-in, like VERIFY) and a claim that never
// reached a verdict (a throttle, the network — a neutral title and the message).

export type ClaimStepOutcome =
    | { claimed: true }
    | { claimed: false; reason: 'invalid'; attemptsLeft: number | null; message: string }
    /** `ownerFixes`: one of the code's own outcomes, so the owner sentence follows the server's words. */
    | { claimed: false; reason: 'other'; message: string; ownerFixes: boolean }
    /** The wizard has flipped `expired` (a 403): the card shows nothing of its own for this one. */
    | { claimed: false; reason: 'session_expired' };

export interface ClaimStepProps {
    /** The tenant host the lede names: `lyrarescue.myrsi.org`. */
    host: string;
    stepIndex: number;
    stepCount: number;
    /** False before sign-in: the card shows the Discord button (or the not-configured banner). */
    hasIdentity: boolean;
    /** `discordConfig.clientId` is present — the button can start OAuth at all. */
    discordConfigured: boolean;
    onSignIn: () => void;
    /** Submit the code. The wizard maps both wire shapes (auth:claim_org data, org:claim throws) onto the outcome; a throw here is a claim that reached no verdict. */
    claim: (code: string) => Promise<ClaimStepOutcome>;
    onClaimed: () => void;
    /** The rsiCodeToken behind the claim was refused: the code field goes, a fresh sign-in is offered. */
    expired?: boolean;
    onSignInAgain?: () => void;
}

const CODE_INPUT = 'w-full rounded-[11px] border border-line-strong bg-well px-[18px] py-[18px] text-center font-mono text-[19px] font-medium uppercase tracking-[0.3em] text-ink outline-hidden transition-[border-color,box-shadow] duration-150 placeholder:tracking-[0.3em] placeholder:text-mute focus:border-accent-line focus:ring-3 focus:ring-accent-soft aria-invalid:border-risk/45 disabled:opacity-50 disabled:pointer-events-none';

function CodeInput({ value, onChange, invalid, disabled }: { value: string; onChange: (next: string) => void; invalid: boolean; disabled: boolean }) {
    const field = useFieldControl();
    return (
        <input
            id={field.id}
            type="text"
            inputMode="text"
            autoComplete="one-time-code"
            autoCapitalize="characters"
            spellCheck={false}
            maxLength={40}
            value={value}
            onChange={(e) => onChange(e.target.value.toUpperCase())}
            placeholder={CLAIM_CODE_PLACEHOLDER}
            aria-invalid={invalid || undefined}
            aria-describedby={field.describedBy}
            required={field.required || undefined}
            disabled={disabled}
            className={CODE_INPUT}
            data-display-control=""
            data-testid="claim-code-input"
        />
    );
}

/** The code the browser setup was opened with, kept by that page in this tab alone (lib/setup/page.ts), so it is not typed twice. */
function codeFromSetup(): string {
    try { return sessionStorage.getItem('myrsi_setup_code') ?? ''; } catch { return ''; }
}
function forgetCodeFromSetup(): void {
    try { sessionStorage.removeItem('myrsi_setup_code'); } catch { /* a browser that keeps nothing has nothing to forget */ }
}

export default function ClaimStep({
    host, stepIndex, stepCount, hasIdentity, discordConfigured, onSignIn, claim, onClaimed, expired = false, onSignInAgain,
}: ClaimStepProps) {
    const [code, setCode] = useState(codeFromSetup);
    const [busy, setBusy] = useState(false);
    // The RULE until the server has counted a miss; its count after one; the bare limit when
    // the wire carries no count (the signed-in org:claim throws). Never a client-side decrement —
    // the server's failed_attempts may already hold a prior person's misses.
    const [attempts, setAttempts] = useState<ClaimAttempts>({ kind: 'rule' });
    const [invalidMessage, setInvalidMessage] = useState<string | null>(null);
    const [refusal, setRefusal] = useState<{ words: string; ownerFixes: boolean } | null>(null);
    const [failure, setFailure] = useState<string | null>(null);
    const [emptyError, setEmptyError] = useState(false);

    const submit = async (e: React.FormEvent<HTMLFormElement>) => {
        e.preventDefault();
        const trimmed = code.trim();
        if (!trimmed) {
            setEmptyError(true);
            return;
        }
        setEmptyError(false);
        setBusy(true);
        try {
            const outcome = await claim(trimmed);
            setFailure(null);
            forgetCodeFromSetup();
            if (outcome.claimed) {
                setInvalidMessage(null);
                setRefusal(null);
                onClaimed();
                return;
            }
            if (outcome.reason === 'session_expired') {
                // The wizard renders the expired banner from its own state; nothing else to say.
                setInvalidMessage(null);
                setRefusal(null);
                return;
            }
            if (outcome.reason === 'invalid') {
                setRefusal(null);
                setInvalidMessage(outcome.message);
                setAttempts(outcome.attemptsLeft === null ? { kind: 'limited' } : { kind: 'left', left: outcome.attemptsLeft });
            } else {
                setInvalidMessage(null);
                setRefusal({ words: outcome.message, ownerFixes: outcome.ownerFixes });
            }
        } catch (err) {
            // No verdict on the code (a throttle, the network): the message under a neutral title,
            // WITHOUT the owner sentence — nothing here is the code's fault.
            setInvalidMessage(null);
            setRefusal(null);
            setFailure(err instanceof Error && err.message ? err.message : CLAIM_FAILED_FALLBACK);
        } finally {
            setBusy(false);
        }
    };

    const invalid = invalidMessage !== null || emptyError;

    return (
        <StepCard aria-labelledby="claim-step-title" data-testid="claim-step" data-claim-phase={hasIdentity ? 'code' : discordConfigured ? 'sign-in' : 'no-discord'}>
            <div className="px-[26px] pb-[26px] pt-[26px]">
                <SectionHead as="div" title={stepEyebrow(stepIndex, stepCount)} />
                <CardTitle><span id="claim-step-title">{CLAIM_TITLE}</span></CardTitle>
                <CardLede>{claimLede(host)}</CardLede>

                {!hasIdentity && !discordConfigured && (
                    <Banner
                        tone="warn"
                        variant="boxed"
                        className="mt-[22px]"
                        icon={<i className="fa-brands fa-discord text-sm" aria-hidden="true" />}
                        title={CLAIM_NO_DISCORD_TITLE}
                        data-testid="claim-no-discord"
                    >
                        {CLAIM_NO_DISCORD_BODY}
                    </Banner>
                )}

                {!hasIdentity && discordConfigured && (
                    <div className="mt-[22px] rounded-[11px] border border-line bg-well px-[18px] pb-[18px] pt-4" data-testid="claim-sign-in">
                        <div className="text-[13.5px] font-semibold leading-[1.4] text-ink">{CLAIM_SIGN_IN_TITLE}</div>
                        <p className="mt-1.5 text-[12.5px] leading-[1.55] text-mute text-pretty">{CLAIM_SIGN_IN_BODY}</p>
                        <div className="mt-[15px]">
                            <DiscordButton onClick={onSignIn} data-testid="claim-discord-button">{CLAIM_SIGN_IN_BUTTON}</DiscordButton>
                        </div>
                    </div>
                )}

                {hasIdentity && expired && (
                    <Banner
                        tone="risk"
                        variant="boxed"
                        className="mt-[22px]"
                        icon={<i className="fa-solid fa-hourglass-end text-sm" aria-hidden="true" />}
                        title={EXPIRED_TITLE}
                        action={onSignInAgain && (
                            <ActionButton variant="link" onClick={onSignInAgain}>{EXPIRED_ACTION}</ActionButton>
                        )}
                        data-testid="claim-expired"
                    >
                        {CLAIM_EXPIRED_BODY}
                    </Banner>
                )}

                {hasIdentity && !expired && (
                    <form onSubmit={submit} noValidate className="mt-[22px]">
                        <Field
                            label={CLAIM_CODE_LABEL}
                            required
                            error={emptyError ? CLAIM_EMPTY : undefined}
                        >
                            <CodeInput value={code} onChange={(next) => { setCode(next); setEmptyError(false); }} invalid={invalid} disabled={busy} />
                        </Field>
                        <div className="mt-[11px] flex flex-wrap items-center gap-x-4 gap-y-1" data-testid="claim-facts" data-invalid={invalidMessage !== null ? '' : undefined}>
                            <MonoLabel size="md" tone="dim" weight="normal">{CLAIM_CASE}</MonoLabel>
                            <MonoLabel size="md" tone="dim" weight="normal" aria-hidden="true">·</MonoLabel>
                            <MonoLabel size="md" tone={invalidMessage !== null ? 'risk' : 'dim'} weight="normal" data-testid="claim-attempts" data-attempts={attempts.kind}>
                                {claimAttemptsWord(attempts)}
                            </MonoLabel>
                        </div>
                        {invalidMessage !== null && (
                            <div role="alert" className="mt-2 flex items-start gap-1.5 text-[12px] text-risk" data-testid="claim-invalid">
                                <i className="fa-solid fa-circle-exclamation mt-[2px] text-[11px]" aria-hidden="true" />
                                <span>{invalidMessage}</span>
                            </div>
                        )}
                        {refusal !== null && (
                            <Banner
                                tone="warn"
                                variant="boxed"
                                className="mt-4"
                                icon={<i className="fa-solid fa-key text-sm" aria-hidden="true" />}
                                title={CLAIM_REFUSED_TITLE}
                                data-testid="claim-refused"
                            >
                                {refusal.ownerFixes ? `${refusal.words} ${CLAIM_WHO_FIXES}` : refusal.words}
                            </Banner>
                        )}
                        {failure !== null && (
                            <Banner
                                tone="warn"
                                variant="boxed"
                                className="mt-4"
                                icon={<i className="fa-solid fa-triangle-exclamation text-sm" aria-hidden="true" />}
                                title={CLAIM_FAILED_TITLE}
                                data-testid="claim-failed"
                            >
                                {failure}
                            </Banner>
                        )}
                        <ActionButton
                            type="submit"
                            variant="primary"
                            loading={busy}
                            trailing={<i className="fa-solid fa-arrow-right text-[11px]" />}
                            className="mt-5 w-full uppercase tracking-[0.1em]"
                        >
                            {CLAIM_ORG}
                        </ActionButton>
                    </form>
                )}
            </div>

            {hasIdentity && (
                <CardFoot>
                    <i className="fa-solid fa-plug-circle-check text-[14px] text-ok" aria-hidden="true" />
                    <div className="min-w-0 flex-1">
                        <div className="text-[12.5px] font-semibold leading-[1.35] text-ink">{CLAIM_FOOT_TITLE}</div>
                        <MonoLabel as="div" size="sm" tone="dim" weight="normal" className="mt-2 tracking-[0.04em]">{CLAIM_FOOT_META}</MonoLabel>
                    </div>
                </CardFoot>
            )}
        </StepCard>
    );
}
