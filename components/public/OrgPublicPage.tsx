import React, { useEffect, useMemo, useState } from 'react';
import type { BanNotice, MaintenanceBootAnswer } from '../../types';
import { shownPhase } from '../../lib/maintenanceWindow';
import BootSplash from '../shared/BootSplash';
import MaintenanceStrip from '../ui/MaintenanceStrip';
import { groundRootProps, type DoorTheme } from '../../lib/orgTheme';
import DoorShell from './DoorShell';
import { CLOCK_STRIP } from './clockStrip';
import SignInDoor, { type DoorMaintenance } from './SignInDoor';
import RefusalCard, { OfflineNoticeBody } from './RefusalCard';
import BanWall from './BanWall';
import { PAGE_WAIT_MS, publicPageSlug, takePublicPageRead } from '../../lib/publicPageRead';
import { ArrivalDoor, DoorPayload, arrivalDoorFor, normalizeDoorPayload, offProjection, stashArrivalDoor, stashableDoor } from './doorCopy';

// =============================================================================
// OrgPublicPage — the org's front door.
// =============================================================================
// Rendered BEFORE the user is authenticated and BEFORE DataContext is populated. It must not
// use useAuth/useData. The payload is the server's projection — `window.__PUBLIC_PAGE__`
// (SSR, api/index.ts injects `getPublicPageData`, the OFF projection too) or the same object
// fetched from `/api/public?resource=page` (a browser that carried the session cookie was sent no
// page, so its boot starts that read, lib/publicPageRead.ts) — and, when neither answers (the org
// suspended: the server refuses its page) or none has within PAGE_WAIT_MS, the OFF projection built
// from nothing but the boot branding, so the band, the plate and the footer still say whose door
// this is. Until then the boot's own splash stands, never a blank.
//
// Two faces. The page (DoorShell) while the org's page is ON, and `/login` on it, which collapses the page to its card.
// SignInDoor, the sign-in alone in the org's brand, while the page is OFF, and on either switch for a failed sign-in (its
// words in the card) and the two refusals the dashboard gate chain reaches before a session exists, the org offline and
// the caller's own ban (each in the card's place). A refusal or a failure is drawn at once, on the boot branding when
// nothing was injected, so its face is chosen from the refusal and never from what the document happened to carry: the
// same ban or failure meets the same door whether the page was injected or lands later, and the wall keeps what was typed
// into it when it does. The gates that pick a refusal, the wizard or the dashboard stay DashboardApp's.

export type DoorRefusal =
    | { kind: 'org_offline' }
    | { kind: 'banned'; notice: BanNotice };

export interface OrgPublicPageProps {
    onLoginClick: () => void;
    /** The boot branding — the OFF projection's whole content when the server has not answered. */
    branding: { name: string; iconUrl: string };
    /** `/login`: internal users bypass the public page and get the OFF-mode card. */
    forceOff?: boolean;
    /** A failed Discord callback, shown in the card (never bounced past the door). */
    authError?: string | null;
    onDismissAuthError?: () => void;
    /** The door with this refusal in the sign-in card's place. */
    refusal?: DoorRefusal;
    /** The org's accent and ground for the door's own root (DoorShell `theme`). Null ⇒ the body's ground. */
    theme?: DoorTheme | null;
    /**
     * The boot's maintenance answer (the unauthenticated boot carries it too): before the close the door wears the window's
     * strip above everything, the heads-up (dismissable) and then SAVING PAUSED. Only its public window.
     */
    maintenance?: MaintenanceBootAnswer | null;
    /** Pins the strip's clock (tests). */
    now?: number;
}

/**
 * The door's maintenance window as shown: the heads-up until it is put away for this visit, then the paused strip, which
 * is not. One answer for the strip, and on the sign-in door for its phone line and its sheet, so one Dismiss puts all away.
 */
function useDoorMaintenance(maintenance: MaintenanceBootAnswer | null, now?: number): DoorMaintenance | null {
    const [clock, setClock] = useState(() => Date.now());
    const [dismissed, setDismissed] = useState(false);
    const hasWindow = !!maintenance?.window;
    useEffect(() => {
        if (now !== undefined || !hasWindow) return undefined;
        const id = window.setInterval(() => setClock(Date.now()), 30_000);
        return () => window.clearInterval(id);
    }, [now, hasWindow]);
    const w = maintenance?.window;
    if (!maintenance || !w) return null;
    const phase = shownPhase(w, maintenance.phase, now ?? clock);
    if (phase === 'paused') return { window: w, kind: 'paused', now };
    if (phase !== 'announced' || dismissed) return null;
    return { window: w, kind: 'heads-up', now, onDismiss: () => setDismissed(true) };
}

interface PublicWindow { __PUBLIC_PAGE__?: unknown; location: { hostname: string; search: string } }

function injectedPayload(): DoorPayload | null {
    if (typeof window === 'undefined') return null;
    return normalizeDoorPayload((window as unknown as PublicWindow).__PUBLIC_PAGE__);
}

const OrgPublicPage: React.FC<OrgPublicPageProps> = ({ onLoginClick, branding, forceOff = false, authError, onDismissAuthError, refusal, theme = null, maintenance = null, now }) => {
    const slug = useMemo(() => publicPageSlug(), []);
    // What the SSR injected. Under a refusal or a failed sign-in with nothing injected the OFF projection from the boot
    // branding is drawn AT ONCE. A suspended org stays on it, its fetch could only 404; any other door wears the org's own
    // page when the read the boot started lands.
    const [payload, setPayload] = useState<DoorPayload | null>(() => injectedPayload());
    const [fetched, setFetched] = useState(false);
    // Once the door has been drawn it stays: a dismissed failure never takes it back to the splash.
    const [drawn, setDrawn] = useState(() => refusal !== undefined || !!authError);
    const holding = !payload && !fetched && !drawn && !refusal && !authError;
    const reads = refusal?.kind !== 'org_offline';
    // Read once, on arrival — `?from=directory` names the directory; anyone else came to the page.
    const [arrived] = useState<ArrivalDoor>(() => (typeof window === 'undefined' ? 'public_page' : arrivalDoorFor(window.location.search)));
    const shownWindow = useDoorMaintenance(maintenance, now);

    useEffect(() => {
        if (payload || fetched || !reads) return;
        let cancelled = false;
        void takePublicPageRead(slug).then((answer) => {
            if (cancelled) return;
            const data = normalizeDoorPayload(answer);
            setFetched(true);
            if (data) setPayload(data);
        });
        return () => { cancelled = true; };
    }, [payload, fetched, reads, slug]);

    useEffect(() => {
        if (!holding) return undefined;
        const id = window.setTimeout(() => setDrawn(true), PAGE_WAIT_MS);
        return () => window.clearTimeout(id);
    }, [holding]);

    if (holding) return <BootSplash branding={branding} />;
    const shown: DoorPayload = payload ?? offProjection(branding);

    // The arrival door: stashed before `login()` leaves for Discord from every sign-in
    // control of the ON page (the band, the card, the two section buttons) — and from nothing
    // else: not `/login`, not the OFF card of a private org. The client home sends it once.
    const door = stashableDoor({ arrived, enabled: shown.enabled, forceOff });
    const handleSignIn = () => {
        if (door) stashArrivalDoor(door);
        onLoginClick();
    };

    const card = refusal
        ? refusal.kind === 'banned'
            // The BANNED card is the wall itself, in the sign-in card's place.
            ? <BanWall notice={refusal.notice} orgName={shown.org.name} />
            : <RefusalCard kind="org_offline"><OfflineNoticeBody /></RefusalCard>
        : undefined;

    // The face from the refusal and the switch alone (never from timing): a refusal or a failed sign-in is always the sign-in
    // door, which only takes the org's own name, mark and notices when its page lands. Dismissed, the switch decides.
    const signInFace = !shown.enabled || refusal !== undefined || !!authError;
    // Under the strip the two share one min-height column on dvh, the shell growing into what the strip leaves, so the
    // footer stays at the foot of the window on a short page rather than one strip's height below it. On the sign-in door
    // the strip is the wide door's: under md the door says the window in one line that opens its notices sheet. The column
    // is the door's too, so it declares the org's ground as the page's own root does: the strip above the door stands on
    // the org's ground, never on a member's own ground the body may wear (lib/ground.ts).
    const hasStrip = !!maintenance?.window;
    const strip = shownWindow ? (
        <MaintenanceStrip
            kind={shownWindow.kind}
            window={shownWindow.window}
            now={shownWindow.now}
            onDismiss={shownWindow.onDismiss}
            className={signInFace ? 'max-md:hidden' : undefined}
        />
    ) : null;
    const page = signInFace ? (
        <SignInDoor
            payload={shown}
            onSignIn={refusal ? undefined : handleSignIn}
            authError={authError}
            onDismissAuthError={onDismissAuthError}
            card={card}
            wall={refusal?.kind === 'banned'}
            theme={theme}
            grow={hasStrip}
            maintenance={shownWindow}
        />
    ) : (
        <DoorShell payload={shown} mode={forceOff ? 'off' : undefined} slug={slug} onSignIn={handleSignIn} theme={theme} grow={hasStrip} />
    );
    return hasStrip ? <div {...groundRootProps(theme)} className={`flex min-h-dvh flex-col ${CLOCK_STRIP}`} data-testid="door-column">{strip}{page}</div> : page;
};

export default OrgPublicPage;
