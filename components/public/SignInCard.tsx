import React, { ReactNode, useEffect, useRef, useState } from 'react';
import { Banner, MonoLabel } from '../shared/ui';
import { cx } from '../shared/ui/surface/cx';
import {
    AUTH_ERROR_EYEBROW, PublicPurpose,
    SIGN_IN_LABEL, SIGN_IN_RETRY_LABEL, signInBody, signInCopyMode, signInFoot,
} from './doorCopy';

// =============================================================================
// SignInCard — the rail card of the front door in both modes, carrying the auth-error state
// the old LoginView showed: a failed Discord callback must be SEEN, in the card, on the door
// — an org with its page on used to bounce a redirect-mismatch / bad-secret / state-check
// failure straight back to the public page with no message at all.
//
// The words describe the ORG (its switch, its purpose, its openings), never the layout a route
// forced: `/login` on a published org keeps the ON copy.
// =============================================================================

export interface SignInCardProps {
    /** The org's page switch, as the projection says it — the copy follows this, not the shell's mode. */
    enabled: boolean;
    purpose?: PublicPurpose;
    /** OPENINGS is on the page (the org recruits and has an Open posting). */
    hasOpenings?: boolean;
    /** Absent ⇒ the button is drawn but does nothing (the admin's preview). */
    onSignIn?: () => void;
    /** Draw the button inert even without a handler (preview); otherwise no handler ⇒ no button. */
    inert?: boolean;
    /** Auth error from a previous callback attempt (e.g. Discord rejected the org's OAuth credentials). */
    authError?: string | null;
    onDismissAuthError?: () => void;
    /**
     * `door`: the sign-in door's card in the server settings' shape (w6-door): SIGN IN over "Welcome back", the words, the
     * button, the foot in its own well, the consent under a rule, padded so the button clears a phone's fold. Default
     * `rail`: the published page's rail card, unchanged.
     */
    shape?: 'rail' | 'door';
}

interface DiscordButtonProps {
    onClick?: () => void;
    /** `door`: the sign-in door's card button, 48px and in sentence case (the portal's). */
    size?: 'band' | 'card' | 'door';
    /** The browser is leaving for Discord: the button keeps its place and says so (`aria-busy`). */
    busy?: boolean;
    children: ReactNode;
    /** The rendered `<button>` (a handler present) — the card focuses it after a failed sign-in. */
    ref?: React.Ref<HTMLButtonElement>;
    'data-testid'?: string;
}

/**
 * The Discord button: the ONE brand literal the canvas keeps, as the `discord` token (a brand,
 * not a hue). A `<button>` with a handler; an inert `<span>` drawn the same without one, so the
 * preview shows the door as a visitor sees it and never signs the admin in.
 *
 * The ink is `text-on-discord`, never `text-ink`: blurple is fixed while the ink token follows
 * the ground, and the pair cleared 4.5:1 on neither ground (3.95 dark, 3.79 light). The canvases
 * draw #fff on it — 4.61:1 — which is what the token is.
 */
export const DiscordButton: React.FC<DiscordButtonProps> = ({ onClick, size = 'card', busy = false, children, ref, ...rest }) => {
    const cls = cx(
        'inline-flex items-center justify-center gap-2.5 bg-discord text-on-discord font-sans leading-none select-none',
        size === 'band' && 'font-bold uppercase rounded-lg px-[15px] py-2.5 text-[11px] tracking-[0.1em]',
        size === 'card' && 'font-bold uppercase w-full rounded-[10px] p-3.5 text-xs tracking-[0.1em]',
        size === 'door' && 'font-semibold w-full h-12 rounded-lg px-4 text-[15px]',
    );
    const glyph = <i className={cx('fa-brands fa-discord', size === 'band' ? 'text-[13px]' : size === 'door' ? 'text-[17px]' : 'text-base')} aria-hidden="true" />;
    if (!onClick) {
        return <span className={cls} aria-hidden="true" {...rest}>{glyph}<span>{children}</span></span>;
    }
    return (
        <button
            ref={ref}
            type="button"
            onClick={onClick}
            aria-busy={busy || undefined}
            className={cx(cls, 'hover:bg-discord-hover transition-colors duration-150 active:scale-[0.98] outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-line')}
            {...rest}
        >
            {glyph}<span>{children}</span>
        </button>
    );
};

/** The failed sign-in, said in the card (both shapes). */
const AuthErrorBanner: React.FC<{ authError: string; onDismissAuthError?: () => void; className?: string }> = ({ authError, onDismissAuthError, className }) => (
    <Banner
        tone="warn"
        variant="boxed"
        className={className}
        icon={<i className="fa-solid fa-triangle-exclamation text-sm" aria-hidden="true" />}
        title={<MonoLabel size="sm" tone="warn" weight="bold">{AUTH_ERROR_EYEBROW}</MonoLabel>}
        action={onDismissAuthError && (
            <button type="button" onClick={onDismissAuthError} className="text-warn/70 hover:text-warn-soft" aria-label="Dismiss">
                <i className="fa-solid fa-xmark text-xs" aria-hidden="true" />
            </button>
        )}
        data-testid="door-auth-error"
    >
        {authError}
    </Banner>
);

/** The words while the browser leaves for Discord: the button keeps its size and says so until the page goes. */
export const SIGN_IN_OPENING_LABEL = 'Opening Discord';
/** How long the button says it is opening Discord when the page has not left by then. */
export const SIGN_IN_OPENING_HOLD_MS = 8_000;

export default function SignInCard({ enabled, purpose, hasOpenings = false, onSignIn, inert = false, authError, onDismissAuthError, shape = 'rail' }: SignInCardProps) {
    const copyMode = signInCopyMode(enabled);
    const body = signInBody({ enabled, purpose, hasOpenings });
    const foot = signInFoot();
    const [opening, setOpening] = useState(false);
    const click = onSignIn
        ? () => {
            if (opening) return;
            onDismissAuthError?.();
            if (shape === 'door') setOpening(true);
            onSignIn();
        }
        : undefined;

    // A failed callback lands the visitor at the top of the page after the redirect; the
    // retry takes focus so the failure is where the eye and the keyboard already are.
    const retryRef = useRef<HTMLButtonElement>(null);
    useEffect(() => {
        if (authError) retryRef.current?.focus();
    }, [authError]);
    // A failure said after a press (the sign-in never left the page) puts the button's own words back: the state is
    // adjusted while rendering, when the failure changes (React's pattern for a prop change), never in an effect.
    const [seenError, setSeenError] = useState(authError);
    if (authError !== seenError) {
        setSeenError(authError);
        if (authError) setOpening(false);
    }
    // A page that did not leave (a begin refused by toast, or never answered) gives the button back after a hold, and a page
    // brought back from the browser's history (bfcache keeps the pressed state) gives it back at once: never a dead button.
    useEffect(() => {
        if (!opening) return undefined;
        const back = (e: PageTransitionEvent) => { if (e.persisted) setOpening(false); };
        const hold = window.setTimeout(() => setOpening(false), SIGN_IN_OPENING_HOLD_MS);
        window.addEventListener('pageshow', back);
        return () => {
            window.clearTimeout(hold);
            window.removeEventListener('pageshow', back);
        };
    }, [opening]);

    if (shape === 'door') {
        const label = opening ? SIGN_IN_OPENING_LABEL : authError ? SIGN_IN_RETRY_LABEL : SIGN_IN_LABEL;
        return (
            <section
                aria-labelledby="door-signin-heading"
                className="flex flex-col gap-4 @min-[48rem]:gap-5 rounded-[12px] border border-accent-line bg-panel p-5 @min-[48rem]:p-8"
                data-testid="door-signin-card"
                data-door-card-mode={copyMode}
                data-door-card-shape="door"
            >
                <div>
                    <MonoLabel as="p" size="sm" tone="accent" weight="bold" className="tracking-[0.16em]">Sign in</MonoLabel>
                    <h2 id="door-signin-heading" className="mt-2 @min-[48rem]:mt-3 font-sans text-[21px] @min-[48rem]:text-[24px] font-semibold leading-tight tracking-[-0.01em] text-ink">Welcome back</h2>
                    <p className="mt-2 font-sans text-[13px] leading-5 text-ink-2 text-pretty" data-testid="door-signin-body">{body}</p>
                </div>
                {authError && <AuthErrorBanner authError={authError} onDismissAuthError={onDismissAuthError} />}
                {(click || inert) && (
                    <DiscordButton ref={retryRef} onClick={click} size="door" busy={opening} data-testid="door-signin-button">{label}</DiscordButton>
                )}
                <div className="flex gap-2.5 rounded-lg border border-line-2 bg-panel-2 p-3">
                    <i className="fa-solid fa-id-badge text-[13px] text-mute mt-0.5 flex-none" aria-hidden="true" />
                    <p className="font-sans text-xs leading-[1.5] text-mute text-pretty" data-testid="door-signin-foot">{foot}</p>
                </div>
            </section>
        );
    }

    return (
        <section
            aria-labelledby="door-signin-heading"
            className="border border-accent-line rounded-[13px] overflow-hidden bg-panel bg-linear-160 from-panel-2 to-panel to-60%"
            data-testid="door-signin-card"
            data-door-card-mode={copyMode}
        >
            <div className="flex items-center gap-2.5 px-[18px] py-3.5 border-b border-line-2">
                <i className="fa-solid fa-right-to-bracket text-[11px] text-accent" aria-hidden="true" />
                <MonoLabel as="h2" id="door-signin-heading" size="sm" tone="ink" weight="bold" className="tracking-[0.22em]">Sign in</MonoLabel>
            </div>
            <div className="px-[18px] pt-[17px] pb-[19px]">
                <p className="font-sans text-[13px] leading-[1.6] text-mute text-pretty" data-testid="door-signin-body">{body}</p>

                {authError && <AuthErrorBanner authError={authError} onDismissAuthError={onDismissAuthError} className="mt-3.5" />}

                {(click || inert) && (
                    <div className="mt-[15px]">
                        <DiscordButton ref={retryRef} onClick={click} data-testid="door-signin-button">{authError ? SIGN_IN_RETRY_LABEL : SIGN_IN_LABEL}</DiscordButton>
                    </div>
                )}

                {/* Nothing read as a sentence goes below 12px — the foot and the consent line at text-xs. */}
                <div className="flex gap-[9px] mt-3.5 pt-3.5 border-t border-line-2">
                    <i className="fa-solid fa-id-badge text-[11px] text-faint mt-[3px]" aria-hidden="true" />
                    <p className="font-sans text-xs leading-[1.55] text-mute text-pretty" data-testid="door-signin-foot">{foot}</p>
                </div>
            </div>
        </section>
    );
}
