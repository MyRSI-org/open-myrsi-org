import React, { useEffect, useRef, useState } from 'react';
import VoiceMark from '../shared/ui/surface/VoiceMark';
import Banner from '../shared/ui/surface/Banner';
import MonoLabel from '../shared/ui/surface/MonoLabel';
import Panel from '../shared/ui/surface/Panel';
import {
    countdownWords,
    keptBeforeWords,
    readPublicWindow,
    runningLong,
    utcClock,
    type PublicMaintenanceWindow,
} from '../../lib/maintenanceWindow';
import { fetchPlatformStatus, STATUS_POLL_MS } from '../../services/platformStatus';
import { documentGround } from '../../lib/ground';

// =============================================================================
// PlatformDownScreen: the platform closed for maintenance, in MyRSI's own voice. It is MyRSI that is closed, not the
// org: the org the visitor was heading to is named small, so they know the address was right.
//
// Two shapes. A WINDOW (lib/maintenanceWindow.ts publicWindow, the only thing drawn from it): the notice's words, WINDOW,
// BACK IN counting down to the expected end, ELAPSED, the two fixed lines, Running long (the end moved later, or passed),
// the operator's update with UPDATED, the reference and a UTC clock. A BARE close (the switch, no window): the stored
// message and nothing that tells the time, because no time was given.
//
// DashboardApp shows it while the server's boot says this caller does not pass (`maintenance.bypass`), never on a role;
// LandingPage and the portal's MaintenanceWall show it without the org line in a platform-wide close. It asks
// /api/status every 30 s and reloads once the close is over. The countdown ticks each second; the tape is static CSS, so
// reduced motion has nothing to still. At 390 px the clock stays and the prose shrinks (2d); it scrolls, never clips.
//
// The page carries its own palette (`data-surface="console"`): the landing page, the operator and an org each paint a
// different surface, and the platform's page reads in the console's at every address. It stands on the ground the page
// wore when it closed (lib/ground.ts, as the crash page does): an org's dashboard on its member's or its own light ground
// closes onto the light console, the landing page and the portal (whose body wears no ground) onto the dark one.
// =============================================================================

export interface PlatformDownScreenProps {
    /** A bare close's words (the operator's maintenance message), shown as written. Ignored while a window applies. */
    message?: string | null;
    /** The window's public projection; null or absent is a bare close. */
    window?: PublicMaintenanceWindow | null;
    /** The org whose address this is (its public branding): named small and muted, never as the speaker. */
    orgName?: string | null;
    orgIconUrl?: string | null;
    /** Pins the clock (tests). Omitted, the page reads the time each second. */
    now?: number;
    /** One quiet control in the footer (the portal's Admin Login, for the operator). */
    footerAction?: React.ReactNode;
    /** Words for the one reading them, above the window (the portal's sign-in words inside a close). */
    notice?: string | null;
}

/** A bare close's heading: what is true, and nothing more. */
export const PLATFORM_DOWN_FALLBACK = 'This site is closed for maintenance.';
/** The lines the server makes true in every close. */
export const CLOSED_FIXED_LINE = 'Sign-in, org pages and new requests are unavailable.';
export const CHECKS_ITSELF = 'This page checks again by itself.';
export const DISCORD_LINE = 'Life-threatening in-game? Use your org’s Discord.';

const pad = (n: number): string => String(n).padStart(2, '0');
const utcNow = (ms: number): string => {
    const d = new Date(ms);
    return `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}`;
};

/** The clock: pinned, or this tab's, read each second while there is a time to tell. */
function useTicking(pinned: number | undefined, ticks: boolean): number {
    const [clock, setClock] = useState(() => Date.now());
    useEffect(() => {
        if (pinned !== undefined || !ticks) return undefined;
        const id = window.setInterval(() => setClock(Date.now()), 1000);
        return () => window.clearInterval(id);
    }, [pinned, ticks]);
    return pinned ?? clock;
}

/**
 * Asks /api/status every 30 s: a newer window (an update, a later end) replaces the one drawn, and once the platform is
 * not closed the page reloads, which boots the app again. An unanswered ask changes nothing.
 */
function useStatusWatch(initial: PublicMaintenanceWindow | null): PublicMaintenanceWindow | null {
    const [live, setLive] = useState<PublicMaintenanceWindow | null>(initial);
    // A new window from the boot or a refusal replaces the drawn one (adjusted during render, not in an effect).
    const [given, setGiven] = useState(initial);
    if (given !== initial) {
        setGiven(initial);
        setLive(initial);
    }
    const hadWindowRef = useRef(initial !== null);
    useEffect(() => {
        let gone = false;
        const ask = (mayReload: boolean) => {
            void fetchPlatformStatus().then((status) => {
                if (gone || !status) return;
                if (status.state !== 'closed') {
                    if (mayReload) window.location.reload();
                    return;
                }
                // The server's window as it stands: a newer one replaces the drawn one, and none (cancelled, then a bare
                // close) clears it, so a countdown it no longer stands behind is never drawn.
                setLive(readPublicWindow(status.window));
            });
        };
        // The landing page and the portal boot with the settings alone: their window comes from the first ask, at once.
        // That first ask never reloads, so a boot and a status that disagree cost a reload every 30 s at most.
        if (!hadWindowRef.current) ask(false);
        const id = window.setInterval(() => ask(true), STATUS_POLL_MS);
        return () => { gone = true; window.clearInterval(id); };
    }, []);
    return live;
}

function OrgLine({ orgName, orgIconUrl }: { orgName: string; orgIconUrl: string | null }) {
    return (
        <p data-org-line="" className="inline-flex max-w-full items-center gap-2 rounded-full border border-line bg-panel-2 py-1.5 pl-2 pr-3.5">
            {orgIconUrl !== null && <img src={orgIconUrl} alt="" className="size-5 flex-none rounded-[5px] object-contain opacity-70 grayscale" />}
            <MonoLabel size="sm" tone="dim" className="min-w-0 truncate">{`You were heading to ${orgName}`}</MonoLabel>
        </p>
    );
}

function WindowBlock({ w, nowMs }: { w: PublicMaintenanceWindow; nowMs: number }) {
    const start = Date.parse(w.closeAt);
    const end = Date.parse(w.expectedEnd);
    const past = nowMs >= end;
    const done = Math.min(1, Math.max(0, (nowMs - start) / Math.max(1, end - start)));
    return (
        <Panel data-window="" padding="none" className="mt-6 w-full text-left">
            <div className="flex flex-wrap items-center gap-x-5 gap-y-3 px-4 sm:px-5 py-4">
                <div className="min-w-0">
                    <MonoLabel as="div" size="xs" tone="faint" weight="semibold">Window</MonoLabel>
                    <div data-window-span="" className="mt-2 font-mono text-[13px] sm:text-[13.5px] font-medium text-ink-2">
                        {`${utcClock(w.closeAt, nowMs).replace(/ UTC$/u, '')} → ${utcClock(w.expectedEnd, nowMs)}`}
                    </div>
                </div>
                <span aria-hidden="true" className="hidden sm:block h-9 w-px bg-line" />
                <div className="min-w-0">
                    <MonoLabel as="div" size="xs" tone={past ? 'warn' : 'info'} weight="semibold">{past ? 'Over by' : 'Back in'}</MonoLabel>
                    <div data-back-in="" className={`mt-1.5 font-mono text-[21px] sm:text-[24px] font-bold leading-none tabular-nums ${past ? 'text-warn' : 'text-ink'}`}>
                        {countdownWords(past ? nowMs - end : end - nowMs)}
                    </div>
                </div>
                <MonoLabel data-elapsed="" size="sm" tone="faint" className="sm:ml-auto tabular-nums">
                    {`${countdownWords(nowMs - start)} elapsed`}
                </MonoLabel>
            </div>
            <div aria-hidden="true" className="h-1 bg-well">
                <div className={`h-full ${past ? 'bg-warn' : 'bg-info'}`} style={{ width: `${Math.round(done * 100)}%` }} />
            </div>
            <ul className="border-t border-line-2 px-4 sm:px-5 py-4 flex flex-col gap-2.5 text-[12.5px] sm:text-[13px] leading-[1.55] text-mute">
                <li className="flex gap-2.5"><i aria-hidden="true" className="fa-solid fa-xmark text-[11px] mt-[4px] w-3 flex-none text-center text-risk" />{CLOSED_FIXED_LINE}</li>
                <li className="flex gap-2.5"><i aria-hidden="true" className="fa-solid fa-check text-[11px] mt-[4px] w-3 flex-none text-center text-ok" />{keptBeforeWords(w.closeAt, nowMs)}</li>
            </ul>
        </Panel>
    );
}

function UpdateBlock({ w, nowMs }: { w: PublicMaintenanceWindow; nowMs: number }) {
    const late = runningLong(w, nowMs);
    const update = w.update;
    if (!late && !update) return null;
    const next = update?.nextAt ? ` Next update at ${utcClock(update.nextAt, nowMs)}.` : '';
    return (
        <div
            data-update=""
            data-late={late ? (late.past ? 'past' : 'later') : undefined}
            // Running late, the box's warn wash is at the wash-scale (styles/surfaces.css): 8% on dark, as drawn; half on light,
            // where at 8% the faint Updated stamp falls under 4.5:1.
            className={`mt-3 w-full text-left flex flex-col sm:flex-row sm:items-start gap-2 sm:gap-3 rounded-[11px] border px-4 py-3.5 ${late ? 'border-warn/30 bg-warn/[calc(8%*var(--sf-wash-scale))]' : 'border-info/30 bg-info/5'}`}
        >
            <i aria-hidden="true" className={`fa-solid ${late ? 'fa-triangle-exclamation text-warn' : 'fa-circle-info text-info'} text-[13px] mt-[2px] flex-none`} />
            <div className="flex-1 min-w-0 break-words">
                {late && <div data-running-long="" className="text-[13px] font-semibold leading-[1.4] text-ink">{late.words}</div>}
                {update && <p className={`${late ? 'mt-1.5 text-mute' : 'text-ink-2'} text-[12.5px] leading-[1.5]`}>{`${update.words}${next}`}</p>}
            </div>
            {update && (
                <MonoLabel data-updated="" size="sm" tone="faint" className="flex-none whitespace-nowrap">
                    {`Updated ${utcClock(update.at, nowMs)}`}
                </MonoLabel>
            )}
        </div>
    );
}

export default function PlatformDownScreen({ message, window: given = null, orgName, orgIconUrl, now: pinnedNow, footerAction, notice }: PlatformDownScreenProps) {
    const w = useStatusWatch(given);
    const nowMs = useTicking(pinnedNow, w !== null);
    // The ground the body wore as the page closed (the server's, the body script's or TenantSurface's): light only there.
    const [ground] = useState(() => documentGround());
    const words = typeof message === 'string' && message.trim() !== '' ? message.trim() : null;
    const org = typeof orgName === 'string' && orgName.trim() !== '' ? orgName.trim() : null;
    const icon = org && typeof orgIconUrl === 'string' && orgIconUrl !== '' ? orgIconUrl : null;

    return (
        // Above everything the shell might still float (the deploy prompt); the page itself scrolls, and the column
        // centres with my-auto so a long message is never pushed past an edge it cannot be scrolled to.
        <main
            data-testid="platform-down"
            data-shape={w ? 'window' : 'bare'}
            data-surface="console"
            data-ground={ground === 'light' ? 'light' : undefined}
            className="fixed inset-0 z-outage h-dvh w-screen overflow-y-auto overflow-x-hidden bg-ground text-ink font-sans antialiased flex flex-col pt-[var(--shell-inset-top)]"
        >
            {/* Maintenance's static tape (blue): decoration, the words below carry the meaning. */}
            <div aria-hidden="true" className="sf-tape sf-tape-info h-1 md:h-1.5 shrink-0" />
            <header className="shrink-0 border-b border-line-2 bg-ground-2">
                <div className="w-full max-w-[960px] mx-auto h-14 px-4 sm:px-6 flex items-center gap-3">
                    <VoiceMark voice="platform" size="sm" />
                    <span data-chip="" className="ml-auto inline-flex items-center gap-2 rounded-md border border-info/30 bg-info/8 px-2.5 py-1.5">
                        <span aria-hidden="true" className="size-1.5 rounded-full bg-info" />
                        <MonoLabel size="xs" tone="info" weight="semibold">Maintenance in progress</MonoLabel>
                    </span>
                </div>
            </header>
            <div className="my-auto w-full max-w-[560px] mx-auto px-4 sm:px-8 py-10 sm:py-14 flex flex-col items-center text-center">
                {typeof notice === 'string' && notice.trim() !== '' && (
                    <Banner tone="warn" variant="boxed" className="mb-6 w-full text-left" data-notice="" icon={<i className="fa-solid fa-triangle-exclamation" />}
                        title={notice} />
                )}
                {org !== null && <OrgLine orgName={org} orgIconUrl={icon} />}
                <div aria-hidden="true" className={`${org !== null ? 'mt-6' : ''} size-14 flex-none rounded-[14px] border border-info/30 bg-info/10 flex items-center justify-center`}>
                    <i className="fa-solid fa-screwdriver-wrench text-[22px] text-info" />
                </div>
                <MonoLabel as="div" size="sm" tone="info" weight="semibold" tracking="wide" className="mt-5">{w ? 'Scheduled maintenance' : 'Maintenance'}</MonoLabel>
                <h1 className="mt-3 text-[21px] sm:text-[26px] font-bold leading-[1.22] tracking-tight text-ink break-words text-pretty">
                    {w ? w.title : PLATFORM_DOWN_FALLBACK}
                </h1>
                {w ? (
                    <>
                        <p data-still-works="" className="mt-3 text-[13px] sm:text-[15px] leading-[1.6] text-mute whitespace-pre-line break-words text-pretty">{w.stillWorks}</p>
                        <WindowBlock w={w} nowMs={nowMs} />
                        <UpdateBlock w={w} nowMs={nowMs} />
                    </>
                ) : (
                    words !== null && (
                        <p data-message="" className="mt-3 text-[13px] sm:text-[15px] leading-[1.6] text-mute whitespace-pre-line break-words text-pretty">{words}</p>
                    )
                )}
                <p className="mt-6 max-w-[440px] text-[12px] leading-[1.6] text-faint text-pretty">{`${CHECKS_ITSELF} ${DISCORD_LINE}`}</p>
            </div>
            <footer className="shrink-0 border-t border-line-2 bg-ground-2">
                <div className="w-full max-w-[960px] mx-auto px-4 sm:px-6 pt-4 pb-[max(1rem,var(--shell-inset-bottom))] flex flex-wrap items-center gap-x-2.5 gap-y-1">
                    <MonoLabel size="sm" tone="faint" weight="semibold" tracking="wide">MyRSI</MonoLabel>
                    {w && (
                        <>
                            <span aria-hidden="true" className="text-trace">·</span>
                            <MonoLabel data-reference="" size="sm" tone="faint">{`Incident ${w.reference}`}</MonoLabel>
                            <MonoLabel data-utc-clock="" size="sm" tone="dim" className="ml-auto tabular-nums">{`UTC ${utcNow(nowMs)}`}</MonoLabel>
                        </>
                    )}
                    {footerAction && <span className={w ? 'w-full sm:w-auto' : 'ml-auto'}>{footerAction}</span>}
                </div>
            </footer>
        </main>
    );
}
