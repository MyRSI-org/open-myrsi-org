import React, { ReactNode, useEffect } from 'react';
import { ActionButton, MonoLabel, StepRail, TopBar } from '../../shared/ui';
import type { StepRailSize, StepRailStep } from '../../shared/ui';
import { cx } from '../../shared/ui/surface/cx';
import { groundRootProps, type DoorTheme } from '../../../lib/orgTheme';
import SetupRings from '../../open/SetupRings';
import { initialsOf, SIGN_OUT, UNCLAIMED_ORG } from './onboardingCopy';

// =============================================================================
// WizardShell — one shell for three journeys.
// =============================================================================
// The org's identity stays in the header for the WHOLE journey so nobody forgets whose door
// they came through: the plate and the uppercase name, a chip when there is something to say
// (CLAIMED, CHANGE PENDING), the Discord identity pill and SIGN OUT on the right. Below: ONE
// rail (StepRail — every step visible from the first screen), then the card slot.
//
// An UNCLAIMED org has no colour and no name to wear — the dashed placeholder plate and the
// word say so.
//
// The root spreads `groundRootProps(theme)`: the org's `data-ground` + the ground's fitted
// vars, on THIS root, never on <body> (tests/tenantSurfaceRoot pins the one body root): the
// setup and the founding journey. A null theme inherits the body's ground (lib/ground.ts): a
// member's own arrival and handle change (each declares the org's while lib/themeGround.ts
// DASHBOARD_LIGHT_LIVE holds the body dark).

export interface WizardShellOrg {
    name: string;
    iconUrl?: string | null;
}

export interface WizardShellIdentity {
    name: string;
    avatarUrl?: string | null;
}

export interface WizardShellRail {
    steps: ReadonlyArray<StepRailStep>;
    current: string;
    /** Defaults to every step before `current`. */
    done?: ReadonlyArray<string>;
    /** The rail's accessible name. */
    label: string;
    size?: StepRailSize;
    onGoTo?: (key: string) => void;
    /** Where there is room, the steps are the rings of the browser setup and the rail stays away: the first setup of a site. */
    rings?: boolean;
    /** Where one step has two cards: which one, so that each starts at its top. */
    card?: string;
}

export interface WizardShellProps {
    /** The org in the header. `null` draws UNCLAIMED ORG (the founding journey before the claim). */
    org: WizardShellOrg | null;
    /** Beside the name: `<Chip tone="ok" size="sm">CLAIMED</Chip>`, `<Chip tone="warn" size="sm">CHANGE PENDING</Chip>`. */
    chip?: ReactNode;
    /** The Discord identity pill. Absent before sign-in. */
    identity?: WizardShellIdentity | null;
    /** SIGN OUT — rendered only when given. */
    onSignOut?: () => void;
    /** A quiet link beside SIGN OUT. */
    headerLink?: ReactNode;
    /** The rail under the header; omit for a card with none. */
    rail?: WizardShellRail;
    /** `card` = the pass's 600px column; `wide` = 1020px for the identity step's two columns. */
    width?: 'card' | 'wide';
    theme?: DoorTheme | null;
    /** Under the card, centred: "Stuck? Ask an admin at {Org}". */
    foot?: ReactNode;
    children: ReactNode;
}

const NAME = 'font-sans font-bold text-[12.5px] tracking-[0.05em] uppercase whitespace-nowrap';

function Plate({ org }: { org: WizardShellOrg | null }) {
    if (!org) {
        return (
            <span
                aria-hidden="true"
                data-testid="wizard-plate"
                data-plate="unclaimed"
                className="inline-flex size-[26px] flex-none items-center justify-center rounded-[7px] border border-dashed border-line-strong bg-well text-dim"
            >
                <i className="fa-solid fa-layer-group text-[11px]" />
            </span>
        );
    }
    return (
        <span
            aria-hidden="true"
            data-testid="wizard-plate"
            data-plate="org"
            className="inline-flex size-[26px] flex-none items-center justify-center overflow-hidden rounded-[7px] bg-linear-160 from-brand to-brand-deep text-on-brand"
        >
            {org.iconUrl
                ? <img src={org.iconUrl} alt="" className="size-full object-cover" />
                : <i className="fa-solid fa-shield-halved text-[13px]" />}
        </span>
    );
}

function IdentityPill({ identity }: { identity: WizardShellIdentity }) {
    return (
        <span
            data-testid="wizard-identity"
            className="inline-flex min-w-0 items-center gap-[9px] rounded-full border border-line bg-panel py-[5px] pl-[6px] pr-3"
        >
            <span
                aria-hidden="true"
                className="inline-flex size-[22px] flex-none items-center justify-center overflow-hidden rounded-full bg-discord font-sans text-[9px] font-bold leading-none text-on-discord"
            >
                {identity.avatarUrl
                    ? <img src={identity.avatarUrl} alt="" className="size-full object-cover" />
                    : initialsOf(identity.name)}
            </span>
            <span className="truncate font-sans text-[11.5px] font-medium text-ink-2">{identity.name}</span>
        </span>
    );
}

export default function WizardShell({
    org,
    chip,
    identity,
    onSignOut,
    headerLink,
    rail,
    width = 'card',
    theme = null,
    foot,
    children,
}: WizardShellProps) {
    const rings = rail?.rings === true;
    const wide = width === 'wide';
    const step = rings ? rail?.card ?? rail?.current : undefined;
    // The next step starts at its top, wherever the last one was left.
    useEffect(() => { if (step !== undefined && window.scrollY > 0) window.scrollTo(0, 0); }, [step]);
    // The keyboard never lands behind the bar at the top or the buttons at the bottom.
    useEffect(() => {
        if (!rings) return undefined;
        const page = document.documentElement.style;
        page.scrollPadding = '78px 0 90px';
        return () => { page.scrollPadding = ''; };
    }, [rings]);
    return (
        <div
            {...groundRootProps(theme)}
            data-testid="wizard-shell"
            className="min-h-dvh pt-(--shell-inset-top) bg-ground font-sans text-ink"
        >
            <TopBar
                size="lg"
                className={rings ? 'min-[1001px]:sticky min-[1001px]:top-0 min-[1001px]:z-20' : undefined}
                brand={(
                    <span className="inline-flex min-w-0 items-center gap-3">
                        <Plate org={org} />
                        <span data-testid="wizard-org-name" className={cx(NAME, org ? 'text-ink' : 'text-mute')}>
                            {org ? org.name : UNCLAIMED_ORG}
                        </span>
                        {chip}
                    </span>
                )}
                right={(
                    <>
                        {identity && <IdentityPill identity={identity} />}
                        {headerLink}
                        {onSignOut && (
                            <ActionButton variant="link" onClick={onSignOut} className="flex-none">
                                <MonoLabel size="sm" tone="dim" className="hover:text-ink">{SIGN_OUT}</MonoLabel>
                            </ActionButton>
                        )}
                    </>
                )}
            />

            <div className={cx(rings && 'min-[1001px]:grid min-[1001px]:grid-cols-[460px_minmax(0,1fr)]')}>
            {rings && rail && (
                <SetupRings
                    steps={rail.steps}
                    current={rail.current}
                    iconUrl={org?.iconUrl}
                    className="hidden min-[1001px]:block"
                />
            )}
            <main className={cx('mx-auto w-full px-4 pb-[34px] pt-[34px]', wide ? 'max-w-[1020px]' : 'max-w-[600px]', rings && !wide && 'min-[1001px]:self-center')}>
                {rail && (
                    <StepRail
                        steps={rail.steps}
                        current={rail.current}
                        done={rail.done}
                        label={rail.label}
                        size={rail.size}
                        onGoTo={rail.onGoTo}
                        className={cx('mx-auto mb-[34px] max-w-[640px]', rings && 'min-[1001px]:hidden')}
                    />
                )}
                <div data-testid="wizard-card-slot">{children}</div>
                {foot != null && (
                    <div className="mt-[18px] flex flex-wrap items-center justify-center gap-2 text-center">{foot}</div>
                )}
            </main>
            </div>
        </div>
    );
}
