import React, { ReactNode, useEffect, useRef, useState } from 'react';
import type { Announcement } from '../../types';
import { Chip, Modal, MonoLabel, OrgNoticeGroup } from '../shared/ui';
import { cx } from '../shared/ui/surface/cx';
import { DoorTheme, groundRootProps } from '../../lib/orgTheme';
import { noticeKind } from '../../lib/orgNotices';
import { prefersReducedMotion } from '../../lib/motion';
import type { PublicMaintenanceWindow } from '../../lib/maintenanceWindow';
import MaintenanceStrip, { MaintenanceLine } from '../ui/MaintenanceStrip';
import SignInCard from './SignInCard';
import { Footer, NoticesCard, Plate } from './DoorShell';
import { CLOCK_STRIP } from './clockStrip';
import { DoorPayload, doorNotices, PREVIEW_STRIP, purposeRecruits } from './doorCopy';

// =============================================================================
// SignInDoor: the org's door while its public page is off.
// =============================================================================
// Sign-in first, in the server settings' shape worn in the org's brand. The org is ONE row (its mark inside quiet rings,
// its name, its motto); the sign-in card (or a refusal in its place) follows it; the org's Login Screen notices (an org
// that has paused still says so) are open beside the card where there is room and fold to ONE line under the org on a
// phone, which opens the notices sheet (the kit Modal: a bottom sheet under md). MyRSI's maintenance window, when there is
// one, is that sheet's first block and, on a phone, one line on top that opens the same sheet. Desktop keeps the split: the
// org and its notices on the left, the card on the right, centred, and nothing the notices do moves it. In the DOM the card
// comes before the notices panel, so a phone (and a keyboard) reaches the sign-in first. None of the public page: no band,
// no banner, no hero plate, no stats, no sections. Discord is the only way in.
//
// The signature moment: one ring leaves the mark on arrival, once (SVG <animate>, so the reduce rules' CSS cannot reach it:
// under Reduce motion, the device's or the member's, it is not drawn at all and the rings stand still).
//
// It carries the sign-in while the page is off (and `/login` then), and on either switch a failed sign-in in the card and
// the two refusals in the card's place: ORG OFFLINE in the card's 420px, and the ban wall, which takes the page's one
// column at 1,080px with the org's name above it. The gates that choose a refusal, the wizard or the dashboard are
// DashboardApp's and unchanged; OrgPublicPage picks this face from the org's switch and the refusal.
//
// Like DoorShell it reads no context and renders before anything is authenticated: everything comes in `payload` (the OFF
// projection the server already sends, or the boot branding's) and `maintenance` (the window's public projection), so
// nothing new is public. Its root is the org's ground root and an @container (the same widths as the viewport scale:
// `@min-[40rem]:` = `sm:`, `@min-[48rem]:` = `md:`), so a preview frame reflows it as a phone.

/** MyRSI's window as the door shows it: the strip's kind and, before the pause, its Dismiss. */
export interface DoorMaintenance {
    window: PublicMaintenanceWindow;
    kind: 'paused' | 'heads-up';
    now?: number;
    /** Heads-up only: puts the window away for this visit (the line, the strip and the sheet's block). */
    onDismiss?: () => void;
}

export interface SignInDoorProps {
    payload: DoorPayload;
    /** Absent ⇒ no sign-in action (a refusal; the preview draws the button inert). */
    onSignIn?: () => void;
    authError?: string | null;
    onDismissAuthError?: () => void;
    /** A refusal, in the sign-in card's place. */
    card?: ReactNode;
    /** The card is the ban wall: one column at the wall's 1,080px instead of the split. */
    wall?: boolean;
    /** The org's accent and ground on this root, never the member's own. Null ⇒ inherit the body. */
    theme?: DoorTheme | null;
    /** Grows into its caller's min-height column (under the maintenance strip) instead of owning the window's height. */
    grow?: boolean;
    /** An admin's preview: the strip on top, the sign-in drawn inert, and the height its frame gives it. */
    preview?: boolean;
    /** MyRSI's window: one line on top on a phone, and the first block of the notices sheet. */
    maintenance?: DoorMaintenance | null;
}

// The rings, in the desktop mark's units (an 80px mark, the board's radii); a phone draws the same set at 0.7 (a 56px mark).
const RINGS: ReadonlyArray<{ r: number; tone: string; dashed?: boolean }> = [
    { r: 60, tone: 'stroke-accent-line' },
    { r: 96, tone: 'stroke-line' },
    { r: 144, tone: 'stroke-line-2' },
    { r: 204, tone: 'stroke-line', dashed: true },
    { r: 276, tone: 'stroke-line-2' },
    { r: 360, tone: 'stroke-line' },
    { r: 456, tone: 'stroke-line-2' },
    { r: 564, tone: 'stroke-line', dashed: true },
    { r: 684, tone: 'stroke-line-2' },
    { r: 820, tone: 'stroke-line' },
];
const RING_EDGE = 900;

// A control focus can be sent to (the kit Modal's list).
const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';
// The way in itself: a live Discord button (the preview draws an inert span, a press in flight disables it).
const SIGN_IN_BUTTON = 'button[data-testid="door-signin-button"]:not([disabled])';

/** True when focus has fallen to the page: the control that held it was taken away. */
const focusLost = (): boolean => {
    const active = document.activeElement;
    return !active || active === document.body || !active.isConnected;
};

/** The quiet rings around the org's mark, and on arrival one ring leaving it (never under Reduce motion). */
function Rings() {
    // Read once, on arrival: the moment is the arrival's, so a later change of mind has nothing left to stop.
    const [still] = useState(() => prefersReducedMotion());
    return (
        <svg
            aria-hidden="true"
            focusable="false"
            viewBox={`${-RING_EDGE} ${-RING_EDGE} ${RING_EDGE * 2} ${RING_EDGE * 2}`}
            fill="none"
            className="pointer-events-none absolute left-1/2 top-1/2 size-[1260px] -translate-x-1/2 -translate-y-1/2 @min-[48rem]:size-[1800px]"
            data-door-rings={still ? 'still' : 'arrival'}
        >
            {RINGS.map((ring) => (
                <circle key={ring.r} r={ring.r} className={ring.tone} strokeWidth={1} vectorEffect="non-scaling-stroke" strokeDasharray={ring.dashed ? '2 6' : undefined} />
            ))}
            {!still && (
                <circle r={RINGS[0].r} className="stroke-accent" strokeWidth={1.5} vectorEffect="non-scaling-stroke" opacity={0} data-door-ring="leaving">
                    <animate attributeName="r" from={RINGS[0].r} to={RING_EDGE} dur="900ms" begin="0s" fill="freeze" calcMode="spline" keyTimes="0;1" keySplines="0.2 0.7 0.2 1" />
                    <animate attributeName="opacity" values="0.9;0" dur="900ms" begin="0s" fill="freeze" />
                </circle>
            )}
        </svg>
    );
}

/** The org's notices folded to one 44px line: the first headline, its kind when it has a hue, how many more; opens the sheet. */
function NoticeLine({ notices, onOpen, className, style }: { notices: Announcement[]; onOpen: () => void; className?: string; style?: React.CSSProperties }) {
    const first = notices[0];
    const kind = noticeKind(first.type);
    const more = notices.length - 1;
    return (
        <button
            type="button"
            onClick={onOpen}
            aria-haspopup="dialog"
            className={cx(
                'flex w-full min-h-11 items-center gap-2 rounded-lg border border-line-2 bg-panel px-3 py-2 text-left cursor-pointer hover:bg-panel-2',
                'outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-line',
                className,
            )}
            style={style}
            data-testid="door-notice-line"
        >
            <i aria-hidden="true" className="fa-solid fa-bullhorn flex-none text-[13px] text-mute" />
            <span className="min-w-0 flex-1 truncate text-[13px] font-semibold leading-5 text-ink">{first.title}</span>
            {kind.tone && <Chip tone={kind.tone} size="sm" className="shrink-0 tracking-[0.08em]">{kind.word}</Chip>}
            {more > 0 && <span className="flex-none font-mono text-xs text-mute tabular-nums"><span className="sr-only">and </span>+{more}<span className="sr-only"> more</span></span>}
            <i aria-hidden="true" className="fa-solid fa-chevron-right flex-none text-[11px] text-mute" />
        </button>
    );
}

export default function SignInDoor({ payload, onSignIn, authError, onDismissAuthError, card, wall = false, theme = null, grow = false, preview = false, maintenance = null }: SignInDoorProps) {
    const { name, iconUrl } = payload.org;
    const notices = doorNotices(payload);
    const signIn = card ? undefined : onSignIn;
    const [sheetOpen, setSheetOpen] = useState(false);
    // The sheet's clock is read once per opening's mount, like the notices card's.
    const [now] = useState(() => Date.now());
    // The card's words describe the org, never the face: the private-page words while its page is off; a failed sign-in at
    // a published org keeps that page's words.
    const hasOpenings = payload.enabled && purposeRecruits(payload.purpose) && (payload.openings ?? []).length > 0;
    const slot = card ?? (
        <SignInCard shape="door" enabled={payload.enabled} purpose={payload.purpose} hasOpenings={hasOpenings} onSignIn={signIn} inert={preview} authError={authError} onDismissAuthError={onDismissAuthError} />
    );
    const split = !wall;
    const openSheet = () => setSheetOpen(true);
    // The sheet holds the window and the notices; with neither left (a dismissed window and no notice) there is no sheet,
    // and it is put away, so a window that comes back later (the pause after a dismissed heads-up) never opens it unasked.
    // Adjusted while rendering (React's pattern for a prop change), never in an effect.
    const hasSheet = maintenance !== null || notices.length > 0;
    if (sheetOpen && !hasSheet) setSheetOpen(false);
    const sheetShown = sheetOpen && hasSheet;
    const stagger = (ms: number) => ({ '--sf-stagger': `${ms}ms` }) as React.CSSProperties;

    // Focus never falls to the page from the sheet. Its Dismiss takes its own block and the window's line, the control the
    // sheet gives focus back to; a close after that has no opener left, and a sheet with nothing left goes under its Dismiss.
    // So after a render in which the sheet was open (the modal held focus) and the sheet went or its window's block changed,
    // focus that fell to the page is put on purpose: on the sheet's notices while it stays, on the sign-in when it goes (a
    // refusal in the card's place takes it whole, so its words are read and never its Sign out pressed by a second Enter). A
    // sheet that was never open moves nothing, so the window's clock never takes focus from the page.
    const rootRef = useRef<HTMLDivElement>(null);
    const cardRef = useRef<HTMLDivElement>(null);
    const sheetKind = maintenance?.kind ?? null;
    const lastSheetRef = useRef<{ shown: boolean; kind: DoorMaintenance['kind'] | null } | null>(null);
    useEffect(() => {
        const last = lastSheetRef.current;
        lastSheetRef.current = { shown: sheetShown, kind: sheetKind };
        if (!last?.shown || (sheetShown && last.kind === sheetKind) || !focusLost()) return;
        if (sheetShown) {
            const dialog = rootRef.current?.querySelector<HTMLElement>('[data-door-sheet]');
            (dialog?.querySelector<HTMLElement>('[data-door-sheet-notices]') ?? dialog?.querySelector<HTMLElement>(FOCUSABLE))?.focus();
            return;
        }
        const card = cardRef.current;
        (card?.querySelector<HTMLElement>(SIGN_IN_BUTTON) ?? card)?.focus();
    }, [sheetShown, sheetKind]);

    return (
        <div
            ref={rootRef}
            {...groundRootProps(theme)}
            className={cx('@container flex flex-col bg-ground text-ink font-sans overflow-x-clip', !preview && (grow ? 'flex-1' : cx('min-h-dvh', CLOCK_STRIP)))}
            data-testid="door-shell"
            data-door-face="sign-in"
            data-door-mode="off"
        >
            {preview && (
                <MonoLabel as="div" size="xs" tone="dim" className="border-b border-line-2 bg-well px-4 @min-[40rem]:px-7 py-2.5 text-center" data-testid="door-preview-strip">{PREVIEW_STRIP}</MonoLabel>
            )}
            <a href="#door-card" className="sr-only focus:not-sr-only fixed top-[calc(0.5rem+var(--shell-inset-top))] left-2 z-50 bg-panel border border-line-2 text-ink text-xs px-3 py-1.5 rounded-sm">Skip to sign in</a>

            {/* On the viewport's md, not the container's: the wide door's strip above this root (OrgPublicPage) gives way below
                md, so the two swap at the one width and a scrollbar's breadth never shows both. */}
            {maintenance && (
                <MaintenanceLine window={maintenance.window} kind={maintenance.kind} now={maintenance.now} onOpen={openSheet} className="md:hidden" />
            )}

            {/* The rings are clipped here (and in the org's section on a phone) by `overflow-clip`, never `-hidden`: hidden makes a
                box that scrolls, and Skip to sign in or Find in page would scroll it with nothing to scroll it back. */}
            <main
                className={cx(
                    'relative flex-1 grid grid-cols-1 content-start overflow-clip',
                    split && '@min-[48rem]:grid-cols-[minmax(0,1.05fr)_minmax(0,1fr)] @min-[48rem]:grid-rows-[1fr_auto_auto_1fr]',
                )}
                data-testid="door-sign-in-grid"
                data-door-layout={split ? 'split' : 'wall'}
            >
                {/* The left column's wash on a wide door: the whole column's height, under the rings. */}
                {split && (
                    <div aria-hidden="true" className="hidden @min-[48rem]:block col-start-1 row-start-1 row-span-4 bg-linear-155 from-accent-soft to-chrome to-62% border-r border-line-2" data-testid="door-wash" />
                )}

                {/* The org: its mark in the rings, its name and motto; on a phone the notices' one line under it. */}
                <section
                    aria-labelledby="door-name"
                    className={cx(
                        'relative overflow-clip px-4 pt-5 pb-4 bg-linear-155 from-accent-soft to-chrome to-62% border-b border-line-2',
                        split
                            ? '@min-[48rem]:col-start-1 @min-[48rem]:row-start-2 @min-[48rem]:overflow-visible @min-[48rem]:bg-none @min-[48rem]:border-b-0 @min-[48rem]:px-16 @min-[48rem]:pt-16 @min-[48rem]:pb-10'
                            : '@min-[40rem]:px-11 @min-[40rem]:py-10',
                    )}
                    data-testid="door-identity"
                >
                    <div className={cx('relative w-full', split ? 'max-w-[560px]' : 'max-w-[1080px] mx-auto')}>
                        <div className="flex items-center gap-3 @min-[48rem]:gap-5">
                            <div className="relative flex-none">
                                <Rings />
                                <div className="relative">
                                    <Plate src={iconUrl} name={name} size="mark" />
                                </div>
                            </div>
                            <div className="relative min-w-0 flex-1 sf-enter" style={stagger(0)}>
                                <h1
                                    className="font-sans text-[26px] leading-[32px] @min-[48rem]:text-[34px] @min-[48rem]:leading-10 font-bold tracking-[-0.02em] text-ink truncate @min-[48rem]:whitespace-normal @min-[48rem]:break-words @min-[48rem]:text-balance"
                                    id="door-name"
                                    data-testid="door-name"
                                >
                                    {name}
                                </h1>
                                {payload.motto && (
                                    <MonoLabel as="p" size="sm" tone="accent" className="mt-0.5 @min-[48rem]:mt-2 tracking-[0.16em] @min-[48rem]:tracking-[0.2em] truncate @min-[48rem]:whitespace-normal @min-[48rem]:text-pretty" data-testid="door-motto">{payload.motto}</MonoLabel>
                                )}
                            </div>
                        </div>
                        {notices.length > 0 && (
                            <NoticeLine notices={notices} onOpen={openSheet} className="relative mt-4 sf-enter @min-[48rem]:hidden" style={stagger(60)} />
                        )}
                    </div>
                </section>

                {/* The way in: the card, or the refusal in its place. On a wide door it holds the right column, centred. */}
                <div
                    className={cx(
                        'relative bg-ground px-4 pt-4 pb-8',
                        split
                            ? '@min-[48rem]:col-start-2 @min-[48rem]:row-start-1 @min-[48rem]:row-span-4 @min-[48rem]:flex @min-[48rem]:items-center @min-[48rem]:justify-center @min-[48rem]:px-12 @min-[48rem]:py-16'
                            : '@min-[40rem]:px-11 @min-[40rem]:pt-8',
                    )}
                    data-testid="door-way-in"
                >
                    <div className={cx('w-full mx-auto', wall ? 'max-w-[1080px]' : 'max-w-[420px]')} data-testid="door-card-column">
                        <div ref={cardRef} id="door-card" tabIndex={-1} className="scroll-mt-4 rounded-[12px] shadow-lift sf-enter outline-hidden" style={stagger(120)}>{slot}</div>
                    </div>
                </div>

                {/* The notices open, under the org on a wide door (one line and the sheet below 48rem). */}
                {notices.length > 0 && (
                    <div
                        className={cx(
                            'relative hidden @min-[48rem]:block',
                            split ? '@min-[48rem]:col-start-1 @min-[48rem]:row-start-3 px-16 pb-16' : 'px-11 pb-12',
                        )}
                        data-testid="door-notices-open"
                    >
                        <div className={cx('w-full', split ? 'max-w-[560px]' : 'max-w-[1080px] mx-auto')}>
                            <NoticesCard notices={notices} orgName={name} orgIconUrl={iconUrl} />
                        </div>
                    </div>
                )}
            </main>

            <Footer name={name} />

            {sheetShown && (
                <Modal open onClose={() => setSheetOpen(false)} title="Notices" bodyClassName="flex flex-col gap-4" data-testid="door-notices-sheet" data-door-sheet="">
                    {maintenance && (
                        <MaintenanceStrip window={maintenance.window} kind={maintenance.kind} now={maintenance.now} onDismiss={maintenance.onDismiss} className="rounded-lg border" />
                    )}
                    {notices.length > 0 && (
                        <OrgNoticeGroup notices={notices} signedBy="org" orgName={name} orgIconUrl={iconUrl || undefined} bareIcon now={now} shown={notices.length} headingLevel={3} tabIndex={-1} className="outline-hidden" data-door-sheet-notices="" />
                    )}
                </Modal>
            )}
        </div>
    );
}
