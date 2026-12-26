import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useConfig } from '../../contexts/ConfigContext';
import { useAuth, useFormatDate } from '../../contexts/AuthContext';
import { useNavActions } from '../../contexts/useNavActions';
import { hasBriefingRows, useReleaseBriefingAccess } from '../../hooks/useReleaseBriefing';
import { PlatformNotice } from '../shared/ui';
import MaintenanceStrip from './MaintenanceStrip';
import { shownPhase } from '../../lib/maintenanceWindow';
import { cx } from '../shared/ui/surface/cx';
import {
    NOTICE_STORAGE_KEY,
    noticeAckKey,
    noticeDismissKey,
    noticeHiddenBy,
    sortForSlot,
} from '../../lib/platformNotices';
import { canOpenPage, type ConsolePageId } from '../../lib/adminConsole/pages';
import { handFocusToMain } from '../layout/handFocusToMain';
import { landWhatChangedWhole } from '../../lib/help/landing';
import type { PlatformNotice as PlatformNoticeData } from '../../types';

// =============================================================================
// PlatformNoticeSlot — MyRSI speaking in the tenant's one top slot. `platformNotices` is a settings-read projection
// the server has already filtered for this caller (audience by the Client ROLE ID, expiry, each kind's rules, the
// org's component reach; lib/platformNotices.ts noticeDeliversToTenant). It arrives on the boot, every `main`, the
// `settings` subset and the `platform_notices` re-read the heartbeat's stamp drives. Nothing here widens what the
// server sent; the slot only
//   - orders it (SLOT_ORDER: incident, degraded, policy, maintenance, resolved, release; billing is the portal's),
//   - draws two bands, then "{n} more notices from MyRSI",
//   - retires what this tab's own clock says has ended (an expiry or a maintenance window passed while it stayed open),
//   - remembers, in this browser only, what was dismissed and which policy was acknowledged. Each memory is of ONE
//     version (`id:updatedAt`): an edited notice shows again, an edited policy asks again. Incident and degraded
//     are never hidden by anything stored. Storage that throws (a private window, blocked site data) costs the
//     memory, never the band.
// It sits in DashboardApp's full-width top stack, under the org's EAM bands (never above the org's own command
// voice), and is never an EAM: no sound, no takeover, no keyboard shortcut.
// =============================================================================

/** The Admin console's What's working: where the band points a viewer who may open it. */
export const CONSOLE_STATUS_PAGE: ConsolePageId = 'connections.status';

/** Bands drawn before the rest fold behind "{n} more notices from MyRSI". */
export const NOTICE_BANDS_SHOWN = 2;

const MINUTE = 60_000;

/** What this browser remembers: dismissal and acknowledgement keys (lib/platformNotices.ts). Never throws. */
function readStored(): Set<string> {
    try {
        const raw = localStorage.getItem(NOTICE_STORAGE_KEY);
        if (!raw) return new Set();
        const parsed: unknown = JSON.parse(raw);
        return new Set(Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === 'string') : []);
    } catch {
        return new Set();
    }
}

function writeStored(keys: ReadonlySet<string>): void {
    try {
        localStorage.setItem(NOTICE_STORAGE_KEY, JSON.stringify([...keys]));
    } catch {
        // Storage unavailable: the dismissal still holds for this tab.
    }
}

/**
 * Still live by this tab's clock. The server stops delivering a notice once it expires (a maintenance window's end,
 * a RESOLVED's 24 hours, an operator's expiry), but a tab that stays open keeps its last projection; the band goes
 * when the time it names has passed. Only ever hides: a date that does not parse leaves the server's answer standing.
 */
function liveAt(n: PlatformNoticeData, nowMs: number): boolean {
    const expires = typeof n.expiresAt === 'string' ? Date.parse(n.expiresAt) : NaN;
    if (Number.isFinite(expires) && expires <= nowMs) return false;
    if (n.kind !== 'maintenance') return true;
    const ends = typeof n.endsAt === 'string' ? Date.parse(n.endsAt) : NaN;
    return !(Number.isFinite(ends) && ends <= nowMs);
}

/** A row the slot can draw at all: an object with an id (the server sends nothing else; this is the belt). */
const drawable = (n: unknown): n is PlatformNoticeData =>
    n !== null && typeof n === 'object' && typeof (n as { id?: unknown }).id === 'string';

// A band takes focus only when the slot hands it over (after "more", or when the band beside it is dismissed): an
// inset ring in the platform's violet, so it is never clipped by the stack and never wears the org's accent. On the light
// ground the violet's word and ring take the deeper literal (the dark violets are 1.5 to 2.4:1 on the light page).
const BAND_FOCUS = 'outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-platform ground-light:focus-visible:outline-platform-deep';
const MORE_FOCUS = 'outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-platform ground-light:focus-visible:outline-platform-deep';

/** Where focus goes once the slot re-renders: a band (by id), or the page's main content when the last band has gone. */
type FocusNext = { to: 'band'; id: string } | { to: 'main' };


export interface PlatformNoticeSlotProps {
    /** Pins the clock (tests, the kit preview). Omitted, the slot reads the time and re-reads it each minute. */
    now?: number;
}

export default function PlatformNoticeSlot({ now: pinnedNow }: PlatformNoticeSlotProps) {
    const { platformNotices, maintenance } = useConfig();
    const fmt = useFormatDate();
    const { setActiveView, openConsole } = useNavActions();
    const { currentUser } = useAuth();
    // The release band's way into what changed for THIS viewer: the changelog, whose "What changed for you" list
    // is first, every row drawn. Offered only while this tab holds a briefing with rows in it (before the ack or
    // after it); never to a Client (the Client ROLE ID). It opens a view to read and acknowledges nothing.
    const { allowed: memberViewer, briefing } = useReleaseBriefingAccess();
    const hasBriefing = hasBriefingRows(briefing);
    const briefingOpener = useMemo(
        () => (hasBriefing ? { onOpen: () => { landWhatChangedWhole(); setActiveView('changelog'); } } : null),
        [hasBriefing, setActiveView],
    );
    // An incident or a degraded band points at What's working. Never to a Client (the system Client ROLE ID, an unplaced role
    // failing closed: the briefing's own viewer rule), whose read the server refuses. A viewer the console's page opens for (its
    // registry gate, admin:access) goes to it, with what to do about each part; every other member to the member's page.
    const consoleStatus = memberViewer && canOpenPage(currentUser?.permissions ?? [], CONSOLE_STATUS_PAGE, () => false);
    const statusOpener = useMemo(
        () => (!memberViewer ? null
            : consoleStatus ? { onOpen: () => openConsole(CONSOLE_STATUS_PAGE) }
                : { onOpen: () => setActiveView('status') }),
        [memberViewer, consoleStatus, openConsole, setActiveView],
    );
    // Read once at mount, in the one place React sanctions a non-deterministic read.
    const [stored, setStored] = useState<ReadonlySet<string>>(() => readStored());
    const [showAll, setShowAll] = useState(false);
    const [clock, setClock] = useState(() => Date.now());
    const nowMs = pinnedNow ?? clock;
    const regionRef = useRef<HTMLElement>(null);
    const focusNextRef = useRef<FocusNext | null>(null);

    const rows = useMemo(() => (Array.isArray(platformNotices) ? platformNotices.filter(drawable) : []), [platformNotices]);
    const maintenanceWindow = maintenance?.window ?? null;
    const hasAny = rows.length > 0 || maintenanceWindow !== null;
    // SAVING PAUSED: one strip, first in the slot and in place of the heads-up, never dismissable while true. The server's
    // phase, moved on by this tab's clock once the pause time has passed (display only: the server refuses the saves, and
    // a refusal swaps the strip in on its own, contexts/ConfigContext.tsx).
    const paused = maintenanceWindow !== null && maintenance !== null && shownPhase(maintenanceWindow, maintenance.phase, nowMs) === 'paused';

    // The kicker's words ("LIVE SINCE 19:40" names the day once it is not today) and the retirements above read the
    // clock: once a minute while there is something to say, never while the slot is empty.
    useEffect(() => {
        if (pinnedNow !== undefined || !hasAny) return undefined;
        const first = window.setTimeout(() => setClock(Date.now()), 0);
        const interval = window.setInterval(() => setClock(Date.now()), MINUTE);
        return () => {
            window.clearTimeout(first);
            window.clearInterval(interval);
        };
    }, [pinnedNow, hasAny]);

    // A dismissal or an acknowledgement made in another tab of this browser holds here too.
    useEffect(() => {
        const onStorage = (e: StorageEvent) => { if (e.key === NOTICE_STORAGE_KEY) setStored(readStored()); };
        window.addEventListener('storage', onStorage);
        return () => window.removeEventListener('storage', onStorage);
    }, []);

    const visible = useMemo(
        () => sortForSlot(rows).filter((n) => liveAt(n, nowMs) && !noticeHiddenBy(n, stored) && !(paused && n.kind === 'maintenance')),
        [rows, nowMs, stored, paused],
    );

    // Focus handed over after a band goes (dismissed, acknowledged) or the rest are shown: never dropped to <body>. To
    // the band that takes the place, or — when the last one went and the slot with it — to the page's main content.
    useEffect(() => {
        const next = focusNextRef.current;
        if (next === null) return;
        focusNextRef.current = null;
        if (next.to === 'main') {
            handFocusToMain();
            return;
        }
        const band = Array.from(regionRef.current?.querySelectorAll<HTMLElement>('[data-notice-id]') ?? []).find((el) => el.dataset.noticeId === next.id);
        band?.focus();
    });

    /** Store one key; the stored set is pruned to the versions delivered now, so it tracks live notices only. */
    const remember = useCallback((key: string, gone: PlatformNoticeData) => {
        const at = visible.findIndex((n) => n.id === gone.id);
        const neighbour = visible[at + 1] ?? visible[at - 1] ?? null;
        focusNextRef.current = neighbour ? { to: 'band', id: neighbour.id } : { to: 'main' };
        setStored((prev) => {
            const live = new Set<string>([key]);
            for (const n of rows) {
                live.add(noticeDismissKey(n));
                live.add(noticeAckKey(n));
            }
            const next = new Set<string>([...prev, key].filter((k) => live.has(k)));
            writeStored(next);
            return next;
        });
    }, [rows, visible]);

    if (visible.length === 0 && !paused) return null;

    const drawn = showAll ? visible : visible.slice(0, NOTICE_BANDS_SHOWN);
    const more = visible.length - drawn.length;

    const showMore = () => {
        const firstBehind = visible[drawn.length];
        if (firstBehind) focusNextRef.current = { to: 'band', id: firstBehind.id };
        setShowAll(true);
    };

    return (
        <section ref={regionRef} aria-label="Notices from MyRSI" data-testid="platform-notice-slot" className="flex flex-col">
            {paused && maintenanceWindow !== null && (
                <MaintenanceStrip kind="paused" window={maintenanceWindow} now={pinnedNow} />
            )}
            {drawn.map((n) => (
                <PlatformNotice
                    key={n.id}
                    notice={n}
                    now={nowMs}
                    prefs={fmt.prefs}
                    variant="strip"
                    // The release band links to the reader's own briefing only when there is one to read;
                    // otherwise it says the build shipped and offers Dismiss alone.
                    briefing={briefingOpener}
                    statusPage={statusOpener}
                    // The kit decides which of these a kind draws: Dismiss on a one-tap kind, Acknowledge on a policy,
                    // neither on incident and degraded.
                    onDismiss={() => remember(noticeDismissKey(n), n)}
                    onAcknowledge={() => remember(noticeAckKey(n), n)}
                    tabIndex={-1}
                    data-notice-id={n.id}
                    className={BAND_FOCUS}
                />
            ))}
            {more > 0 && (
                <div className="border-b border-platform-line bg-platform-soft">
                    {/* The tint runs the full width; the disclosure sits in the bands' own measure (the kit strip's
                        content row), so on a wide screen it starts where their words do: the chevron in the bands'
                        glyph column, its words in their text column (15 px in, a 15 px glyph, a 13 px gap). */}
                    <div data-more-row="" className="max-w-7xl mx-auto px-[15px]">
                        <button
                            type="button"
                            onClick={showMore}
                            aria-expanded={false}
                            data-testid="platform-notice-more"
                            className={cx(
                                'inline-flex items-center gap-[13px] min-h-11 text-[12px] font-semibold text-platform-2 ground-light:text-platform-deep hover:underline underline-offset-2 rounded-[4px] cursor-pointer',
                                MORE_FOCUS,
                            )}
                        >
                            <i className="fa-solid fa-chevron-down text-[10px] w-[15px] flex-none text-center" aria-hidden="true" />
                            {more === 1 ? '1 more notice from MyRSI' : `${more} more notices from MyRSI`}
                        </button>
                    </div>
                </div>
            )}
        </section>
    );
}
