import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNow } from '../../shared/ui/surface/useNow';
import { useAuth, useFormatDate } from '../../../contexts/AuthContext';
import { useConfig } from '../../../contexts/ConfigContext';
import { useData } from '../../../contexts/DataContext';
import { useOperations } from '../../../contexts/OperationsContext';
import { useNavActions } from '../../../contexts/useNavActions';
import { useOperationsRead } from '../../../hooks/useOperationsRead';
import { useActionRequired } from '../../../hooks/useActionRequired';
import { HOME_ARRANGE_EVENT, takeHomeArrange } from '../../../lib/homeArrange';
import { noticeAudienceTag, noticesForReader } from '../../../lib/orgNotices';
import { roleGrantsOf } from '../../../lib/officeGrants';
import { ActionButton, OrgNoticeGroup } from '../../shared/ui';
import { cx } from '../../shared/ui/surface/cx';
import { CLASSIFIED_MARK } from '../../../lib/capture/marks';
import { isClassifiedOperation } from '../../../lib/operations/classified';
import { NEEDS_YOU_HREF, useNeedsYouDoor } from '../needsYou/needsYouDoor';
import CrewStrip from './CrewStrip';
import HomeStrip from './HomeStrip';
import { needsFloorOf, needsStateOf } from './needsState';
import { NeedsYouRailView } from './NeedsYouRail';
import ReleaseBriefing from './ReleaseBriefing';
import StartHereLine from './StartHereLine';
import { TonightVoteContext, type TonightVoteSource } from './tonightVote';
import { useHomeLayout } from './useHomeLayout';
import { nextOperation } from './bridgeModel';
import WidgetGrid from './WidgetGrid';
import WidgetTray from './WidgetTray';

/**
 * The member home, the Bridge. One full-width column, top to bottom: the band (the org's banner or accent, its mark, the
 * greeting, the live line, the viewer's duty state); the release briefing while the viewer has one unread; the Wiki's one
 * Start here line in a member's first 14 days; Needs you, capped at three tiles with its door to the Needs-you page; On
 * duty now; the org's notices, one quiet line each; then the member's widgets under Edit layout: in edit mode the layout
 * tray, and the widget grid (twelve columns, each widget wide or narrow by its spec). No right column — the radio's door
 * is the header chip (the shell's rule). At phone width everything is one column.
 *
 * The band, Needs you, On duty now and the notices are fixed; the widgets are the member's (`useHomeLayout`). The page
 * holds ONE clock (`now`, on a 30-second timer; react-hooks/purity forbids reading it in render) and takes the one feed
 * (`useActionRequired()`) for Needs you, which says no figure before the inbox has answered, nor "nothing" before People
 * Ops has too (`needsStateOf`). It reads nothing the home did not already read. A Client never lands here: DashboardApp
 * routes the Client tier to its own home.
 *
 * Gone from the v15 dashboard: the metric strip, the quick-actions bar and the feature tabs; the creates are their
 * modules' own. The band is the Bridge's, on data the home already held.
 */

const CLOCK_TICK_MS = 30_000;
/** Needs you on Home shows this many tiles; the rest are on the Needs-you page. */
const NEEDS_YOU_CAP = 3;

export default function MemberHome() {
    const { currentUser } = useAuth();
    const { announcements } = useData();
    const { brandingConfig } = useConfig();
    const fmt = useFormatDate();
    const feed = useActionRequired();
    const { needsYou, readAgain } = feed;
    const home = useHomeLayout();
    const now = useNow(CLOCK_TICK_MS);
    // Where focus goes when the release briefing is dismissed: the band's greeting, never <body>.
    const stripHeadingRef = useRef<HTMLHeadingElement>(null);
    const focusStrip = useCallback(() => stripHeadingRef.current?.focus(), []);
    // Signature touch 01: the Government strip hands its soonest owed vote up to Tonight's ribbon (tonightVote.ts).
    const [tonightVote, setTonightVote] = useState<TonightVoteSource | null>(null);

    const { arranging, startArranging, doneArranging } = home;
    const toggleArrange = useCallback(() => {
        if (arranging) doneArranging();
        else startArranging();
    }, [arranging, doneArranging, startArranging]);

    // `?view=dashboard&arrange=1` (an ask's answer, read on the tray) opens Arrange once: taken when the home mounts, or
    // at once while it is up (lib/homeArrange.ts). A request while already arranging is spent and changes nothing.
    const arrangingRef = useRef(arranging);
    useEffect(() => { arrangingRef.current = arranging; }, [arranging]);
    useEffect(() => {
        let gone = false;
        const take = () => {
            if (!gone && takeHomeArrange() && !arrangingRef.current) startArranging();
        };
        void Promise.resolve().then(take);
        window.addEventListener(HOME_ARRANGE_EVENT, take);
        return () => {
            gone = true;
            window.removeEventListener(HOME_ARRANGE_EVENT, take);
        };
    }, [startArranging]);

    // The org's notices: up now, and addressed to the viewer by what they hold ('Member' reaches Dispatchers and Admins
    // too). One rule for both homes and the server: lib/orgNotices noticesForReader, on the reader's ROLE grants.
    const heldPermissions = currentUser?.permissions;
    const officePermissions = currentUser?.officePermissions;
    const permissions = useMemo(() => roleGrantsOf({ permissions: heldPermissions, officePermissions }), [heldPermissions, officePermissions]);
    const visibleAnnouncements = useMemo(() => noticesForReader(announcements, { permissions }, now), [announcements, permissions, now]);
    // An officer's home mixes Admins' notices with what every member reads: when it does, the narrow ones say so.
    const tags = useMemo(() => {
        const byId = new Map(visibleAnnouncements.map((a) => [a.id, noticeAudienceTag(a.audience, permissions)] as const));
        const mixed = [...byId.values()].some((t) => t === null) && [...byId.values()].some((t) => t !== null);
        return mixed ? byId : null;
    }, [visibleAnnouncements, permissions]);

    // Needs you's door to its own page.
    const openNeedsYou = useNeedsYouDoor();
    const needsDoor = useMemo(() => ({ href: NEEDS_YOU_HREF, onOpen: openNeedsYou }), [openNeedsYou]);

    // Signature touch 06: Needs you's empty says what comes next, the band's own next operation (the same landed read, never
    // one of its own); without one the line is left out.
    const { operations } = useOperations();
    const opsRead = useOperationsRead().state;
    const { viewOperationDetails } = useNavActions();
    const myOrgId = currentUser?.organizationId ?? null;
    const nextOp = useMemo(() => (opsRead === 'ok' ? nextOperation(operations, now, myOrgId) : null), [opsRead, operations, now, myOrgId]);
    const nextUp = nextOp && nextOp.scheduledStart ? (
        // The next operation's name is a classified operation's name when it is one: drawn as a block in a report's picture.
        <span data-testid="needs-you-next" {...(isClassifiedOperation(nextOp) ? CLASSIFIED_MARK : {})}>
            {'Next up: '}
            <button
                type="button"
                onClick={() => viewOperationDetails(nextOp)}
                className="rounded-sm font-semibold text-accent hover:underline outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-line"
            >
                {nextOp.name}
            </button>
            {' at '}
            <span className="font-mono text-ink tabular-nums">{fmt.time(nextOp.scheduledStart)}</span>.
        </span>
    ) : null;

    if (!currentUser) return null;

    return (
        <TonightVoteContext value={setTonightVote}>
        <div className="flex flex-col gap-6 pb-8" data-testid="member-home">
            <HomeStrip now={now} headingRef={stripHeadingRef} vote={tonightVote} />
            <ReleaseBriefing onDismissed={focusStrip} />
            <StartHereLine now={now} />
            <NeedsYouRailView
                items={needsYou}
                state={needsStateOf(feed, needsYou.length)}
                onRetry={readAgain}
                cap={NEEDS_YOU_CAP}
                door={needsDoor}
                count={feed.openActionCount}
                floor={needsFloorOf(feed, needsYou.length)}
                nextUp={nextUp}
            />
            <CrewStrip now={now} />
            <OrgNoticeGroup
                lines
                notices={visibleAnnouncements}
                orgName={brandingConfig?.name || 'your org'}
                orgIconUrl={brandingConfig?.iconUrl || undefined}
                prefs={fmt.prefs}
                now={now}
                rowTag={tags ? (n) => tags.get(n.id) ?? null : undefined}
                data-testid="home-notices"
            />
            <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
                <h2 className="text-[19px] font-semibold leading-[1.3] tracking-[-0.01em] text-accent">Your widgets</h2>
                <span className="flex-1" />
                <ActionButton
                    variant={arranging ? 'primary' : 'ghost'}
                    size="sm"
                    aria-pressed={arranging}
                    onClick={toggleArrange}
                    icon={<i aria-hidden="true" className={cx('fa-solid text-[11px]', arranging ? 'fa-check' : 'fa-sliders')} />}
                >
                    {arranging ? 'Done' : 'Edit layout'}
                </ActionButton>
            </div>
            {arranging && <WidgetTray groups={home.tray} onAdd={home.add} now={now} />}
            <WidgetGrid
                placed={home.placed}
                now={now}
                arranging={arranging}
                onMoveUp={home.moveUp}
                onMoveDown={home.moveDown}
                onMoveTo={home.moveTo}
                onHide={home.hide}
            />
        </div>
        </TonightVoteContext>
    );
}
