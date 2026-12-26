import React, { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ActionButton, ModuleHeader, MonoLabel, Pager, Panel, Refreshing, TabStrip, useCursorPages, type CursorPage } from '../../shared/ui';
import { useFormatDate } from '../../../contexts/AuthContext';
import { useAnnouncements } from '../../../contexts/AnnouncementsContext';
import { useConfig } from '../../../contexts/ConfigContext';
import { useModalActions } from '../../../contexts/useModalActions';
import { useNavigation } from '../../../contexts/NavigationContext';
import { useViewGateContext } from '../../../hooks/useJumpTo';
import { useNow } from '../../../hooks/useNow';
import { isEamId } from '../../../lib/eam';
import type { BroadcastsTab } from '../../../lib/addressable';
import { splitNotices } from '../../../lib/orgNotices';
import { formatUserDate, type FormatPrefs } from '../../../lib/time';
import type { EamLogEntry, EamLogPage } from '../../../types';
import { fetchEamLogPage } from './eamReads';
import { EAM_UPDATE_WINDOW_EVENT, RECONNECTED_WINDOW_EVENT } from './eamModel';
import { useEamSignals } from './useKeysetList';
import { deskHalves, type DeskHalves } from './deskModel';
import EamLogTable from './EamLogTable';
import EamDeliveryPanel from './EamDeliveryPanel';
import EamThreadPanel from './EamThreadPanel';
import EamQuietPanel from './BroadcastsNow';
import NoticesNow from './NoticesNow';
import PastNotices from './PastNotices';
import { useNoticeActions } from './useNoticeActions';
import { dialogIntent } from '../../../lib/screenPreload';
import PageBody from '../../shared/ui/surface/PageBody';

const SIGNALS = [EAM_UPDATE_WINDOW_EVENT, RECONNECTED_WINDOW_EVENT] as const;
const SIGNAL_DEBOUNCE_MS = 1_000;

const SKELETON_LINE = 'block h-3 rounded bg-well animate-pulse';
const PANEL_HEAD = 'flex items-center justify-between gap-3 border-b border-line-2 px-[18px] py-3';
const HEADING_FOCUS = 'rounded-sm outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-line';

/** "Who didn't get it" in the Now slot shows this many rows before Show all: the log under it stays in reach. */
export const NOW_DELIVERY_ROWS = 8;

type Prefs = FormatPrefs | undefined;
type Slots = (now: React.ReactNode, past: React.ReactNode) => React.ReactNode;

const TAB_ITEMS = [{ key: 'eam', label: 'Emergency messages' }, { key: 'notices', label: 'Notices' }];

/**
 * OPERATE › Broadcasts, the org's one voice: what the org is saying now, the two ways to say something, and
 * everything it has said. The kit ModuleHeader ("Broadcasts", one page, no sections) carries New notice for a notices
 * holder and Issue EAM for a sender; under it, one kit TabStrip tab per half, in the address.
 *
 *   - Emergency messages (the bare view): the message now (BroadcastsNow: on a quiet day the newest message as it ended,
 *     how far it got and Who didn't get it; while one is live, or one is picked, that message's delivery panel in its
 *     place), then the messages of the last 90 days (keyset pages on the kit Pager, Newer / Older).
 *   - Notices: the notices up now (NoticesNow: Edit, Take down with an Undo), then the past notices (PastNotices: Post
 *     again, Delete).
 *
 * Each half is drawn, and read, only for its own permission (deskHalves) and only while its tab is open: a viewer with
 * one half has no tabs, a sender who cannot post notices never sees one here, and a notices holder never reads the log.
 * A Client never opens it (the nav gate and DashboardApp), and draws nothing if they arrive anyway. The server gates every
 * read and write the same way.
 *
 * Which message is open is the navigation's `viewingEamId`: the address `?view=broadcasts&eam=<id>` (a holder's bell
 * row or push, the band's "Who didn't get it", Back and Forward) arrives through it, and a pick goes out through
 * `viewEam`, so the address bar has ONE writer (components/layout/AddressableRecords.tsx). With none named, a live
 * message opens by itself: during an emergency the open question is who is still out there.
 */
export default function BroadcastsView() {
    const halves = deskHalves(useViewGateContext());
    // Hidden, never a refused shell: the sidebar and the deep-link gate already keep everyone else out.
    if (!halves.eam && !halves.notices) return null;
    return <Desk halves={halves} />;
}

function Desk({ halves }: { halves: DeskHalves }) {
    const fmt = useFormatDate();
    const { brandingConfig } = useConfig();
    const { openNoticeModal, openIssueEamModal } = useModalActions();
    const { broadcastsTab, viewingEamId, openBroadcasts, replaceBroadcastsTab } = useNavigation();
    const orgName = brandingConfig?.name || 'your org';
    const orgIconUrl = brandingConfig?.iconUrl || undefined;
    const tabsId = useId();

    const both = halves.eam && halves.notices;
    // The tab on screen: the half the viewer has, else the one the address names; a message open is on the emergency messages.
    const tab: BroadcastsTab = !halves.eam ? 'notices'
        : halves.notices && broadcastsTab === 'notices' && viewingEamId === null ? 'notices' : 'eam';
    // An address naming Notices to a viewer without them is put right (a replace, never a step): it names what is shown.
    useEffect(() => {
        if (broadcastsTab === 'notices' && !halves.notices) replaceBroadcastsTab(null);
    }, [broadcastsTab, halves.notices, replaceBroadcastsTab]);
    const toTab = (key: string) => (key === 'notices' ? 'notices' : null);

    const actions = (
        <>
            {halves.notices && (
                <ActionButton variant="ghost" size="sm" className="max-md:min-h-11" onClick={() => openNoticeModal()} {...dialogIntent('notice')} icon={<i className="fa-solid fa-plus text-[10px]" aria-hidden="true" />}>
                    New notice
                </ActionButton>
            )}
            {halves.eam && (
                <ActionButton variant="alarm" size="sm" className="max-md:min-h-11" onClick={() => openIssueEamModal()} {...dialogIntent('eam')} icon={<i className="fa-solid fa-tower-broadcast text-[11px]" aria-hidden="true" />}>
                    Issue EAM
                </ActionButton>
            )}
        </>
    );

    const stack: Slots = (now, past) => <>{now}{past}</>;

    return (
        <div data-testid="broadcasts-view" className="h-full flex flex-col overflow-hidden">
            <ModuleHeader icon="fa-bullhorn" title="Broadcasts" sections={[]} sectionsLabel="Broadcasts" actions={actions} />
            <div className="flex-1 overflow-y-auto py-5 md:py-6">
                <PageBody className="flex flex-col gap-5">
                    {both && (
                        <TabStrip
                            idPrefix={tabsId}
                            aria-label="Broadcasts"
                            items={TAB_ITEMS}
                            value={tab}
                            onChange={(key) => { if (key !== tab) openBroadcasts(toTab(key)); }}
                            onKeySelect={(key) => { if (key !== tab) replaceBroadcastsTab(toTab(key)); }}
                        />
                    )}
                    <div
                        id={both ? `${tabsId}-panel` : undefined}
                        role={both ? 'tabpanel' : undefined}
                        aria-labelledby={both ? `${tabsId}-tab-${tab}` : undefined}
                        data-broadcasts-tab={tab}
                        className="flex flex-col gap-5"
                    >
                        {tab === 'eam'
                            ? <EamHalf>{(now, log) => stack(now, log)}</EamHalf>
                            : <NoticesHalf orgName={orgName} orgIconUrl={orgIconUrl} prefs={fmt.prefs}>{stack}</NoticesHalf>}
                    </div>
                </PageBody>
            </div>
        </div>
    );
}

/** The notices half, mounted only for a notices holder on its tab: the notices up now and the ones that came down, and their writes. */
function NoticesHalf({ orgName, orgIconUrl, prefs, children }: { orgName: string; orgIconUrl?: string; prefs: Prefs; children: Slots }) {
    const { announcements, noticesUpMeta, noticesPastMeta } = useAnnouncements();
    const { openNoticeModal } = useModalActions();
    const notices = useNoticeActions();
    const clock = useNow(15_000).getTime();
    // A notice taken down a moment ago is down on screen at once, not at the next tick.
    const now = Math.max(clock, notices.mark);
    const { up, past } = useMemo(() => splitNotices(announcements ?? [], now), [announcements, now]);

    const nowNode = (
        <div className="flex min-w-0 flex-col gap-2">
            {notices.refusal && <p role="alert" className="text-[12.5px] text-risk" data-testid="notice-refusal">{notices.refusal}</p>}
            <NoticesNow
                className="flex-1"
                notices={up}
                orgName={orgName}
                orgIconUrl={orgIconUrl}
                prefs={prefs}
                now={now}
                busy={notices.busy}
                onEdit={(n) => openNoticeModal(n)}
                onTakeDown={(n) => { void notices.takeDown(n); }}
                cutAt={noticesUpMeta?.saturated ? noticesUpMeta.cap : null}
            />
        </div>
    );
    const pastNode = (
        <PastNotices
            notices={past}
            orgName={orgName}
            prefs={prefs}
            now={now}
            busy={notices.busy}
            onAgain={(n) => openNoticeModal(n, 'again')}
            onDelete={(n) => { void notices.remove(n); }}
            cutAt={noticesPastMeta?.saturated ? noticesPastMeta.cap : null}
        />
    );
    return <>{children(nowNode, pastNode)}</>;
}

/**
 * The emergency-message half, mounted only for a sender on its tab: the log's pages (the kit's cursor pager over `eam_log`), its
 * first page kept for the Now panel whatever page the reader is on, the open message and where focus goes.
 */
function EamHalf({ children }: { children: (now: React.ReactNode, log: React.ReactNode) => React.ReactNode }) {
    const fmt = useFormatDate();
    const { viewingEamId, viewEam, setActiveView } = useNavigation();
    const clock = useNow(30_000).getTime();
    // Shape-checked: an id that is not a uuid opens nothing and never becomes a request.
    const picked = isEamId(viewingEamId) ? viewingEamId.toLowerCase() : null;

    // Page 1 of the log, whatever page the reader is on: the Now panel's newest message, the live one, and when the
    // log began. Only the newest read of it lands.
    const [first, setFirst] = useState<{ page: EamLogPage | null; failed: boolean }>({ page: null, failed: false });
    const firstSeqRef = useRef(0);
    const aliveRef = useRef(true);
    useEffect(() => {
        aliveRef.current = true;
        return () => { aliveRef.current = false; };
    }, []);
    const load = useCallback(async (cursor: string | null): Promise<CursorPage<EamLogEntry, string>> => {
        if (cursor !== null) {
            const page = await fetchEamLogPage(cursor);
            return { rows: page.entries, next: page.next };
        }
        const mine = ++firstSeqRef.current;
        try {
            const page = await fetchEamLogPage(null);
            if (aliveRef.current && mine === firstSeqRef.current) setFirst({ page, failed: false });
            return { rows: page.entries, next: page.next };
        } catch (e) {
            if (aliveRef.current && mine === firstSeqRef.current) setFirst((f) => ({ page: f.page, failed: true }));
            throw e;
        }
    }, []);
    const log = useCursorPages<EamLogEntry, string>(load, undefined, { query: 'eam_log' });

    // Realtime: on page 1 the log is re-read in place; on a later page the page holds still (the rows under the reader
    // never move) while the Now panel's page 1 is read again, and a line offers the newest. Page 1 with an Older read
    // still out is a later page in the making (the pager's refresh waits for nothing then): it takes the same path, so
    // a message that just went live still opens and the page the Older lands on offers the newest.
    const logRef = useRef(log);
    useLayoutEffect(() => { logRef.current = log; });
    const [changed, setChanged] = useState(false);
    const onSignal = useCallback(() => {
        const now = logRef.current;
        const leaving = now.status === 'loading' && now.rows.length > 0;
        if (now.page === 1 && !leaving) {
            now.refresh();
            return;
        }
        load(null).catch(() => undefined);
        setChanged(true);
    }, [load]);
    useEamSignals(onSignal, SIGNALS, SIGNAL_DEBOUNCE_MS);
    // Back on page 1 (Newer) after a change: the held page is read again.
    const [refreshAsks, setRefreshAsks] = useState(0);
    if (changed && log.page === 1 && log.status !== 'loading') {
        setChanged(false);
        setRefreshAsks((n) => n + 1);
    }
    useEffect(() => { if (refreshAsks > 0) logRef.current.refresh(); }, [refreshAsks]);
    const showNewest = () => {
        setChanged(false);
        log.reload();
    };

    const firstEntries = first.page?.entries ?? [];
    const newest = firstEntries[0] ?? null;
    const newestLive = firstEntries.find((e) => e.live) ?? null;
    const openId = picked ?? newestLive?.id ?? null;
    // A log drawn from its last answer (Refreshing) fills no panel: the message opened reads for itself.
    const openEntry = firstEntries.find((e) => e.id === openId) ?? (log.remembered ? null : log.rows.find((e) => e.id === openId)) ?? null;
    // The log began when v16 did (nothing was back-filled): until it spans its 90 days it says so.
    const since = first.page?.since ?? null;
    const sinceDay = since ? formatUserDate(since, fmt.prefs) : null;
    const firstStatus: 'loading' | 'ready' | 'error' = first.page ? 'ready' : first.failed ? 'error' : 'loading';
    // A re-read of page 1 failed after one landed: the Now panel keeps what it has but no longer claims it is current.
    const firstStale = first.failed && first.page !== null;

    // A pick moves focus to the panel's heading (read out, and scrolled to). A message opened from outside (a link,
    // Back) leaves focus where the reader has it, unless it was in the panel that just went, in which case it lands on
    // the new one rather than falling to the page. Close lands on the quiet panel's heading.
    const headingRef = useRef<HTMLHeadingElement>(null);
    const quietRef = useRef<HTMLHeadingElement>(null);
    const focusPickRef = useRef(false);
    const closingRef = useRef(false);
    const shownPickRef = useRef(picked);
    useEffect(() => {
        if (shownPickRef.current === picked) return;
        shownPickRef.current = picked;
        // Close is one move: whatever it led to, it is spent here, so a later Back never pulls focus by it.
        const closing = closingRef.current;
        closingRef.current = false;
        if (closing && openId === null) {
            quietRef.current?.focus();
            return;
        }
        const lost = document.activeElement === null || document.activeElement === document.body;
        if (focusPickRef.current || lost) headingRef.current?.focus();
        focusPickRef.current = false;
    }, [picked, openId]);

    const onSelect = (entry: EamLogEntry) => {
        if (entry.id === openId) {
            // Already open: nothing changes on screen, so take the reader there now.
            headingRef.current?.focus();
            if (picked === null) viewEam(entry.id);
            return;
        }
        focusPickRef.current = true;
        viewEam(entry.id);
    };
    const retryFirst = () => {
        if (logRef.current.page === 1) logRef.current.retry();
        else load(null).catch(() => undefined);
    };

    // Close is offered for a message the reader picked, not for the live one (it would open again by itself).
    const canClose = picked !== null && picked !== newestLive?.id;
    const close = () => {
        closingRef.current = true;
        setActiveView('broadcasts');
    };
    const openLive = openEntry?.live === true;

    const nowNode = openId ? (
        <Panel
            as="div"
            padding="none"
            tone={openLive ? 'danger' : 'default'}
            // Live is louder than quiet: a full risk border and the risk rule down its left edge.
            className={`relative min-w-0 animate-rise ${openLive ? 'border-risk/70 before:absolute before:inset-y-0 before:left-0 before:w-[3px] before:bg-risk' : ''}`}
            data-testid="eam-now-open"
            data-live={openLive || undefined}
        >
            <div className={PANEL_HEAD}>
                <MonoLabel as="p" size="sm" tone={openLive ? 'risk' : 'accent'} weight="bold" className="tracking-[0.16em]">Emergency message</MonoLabel>
                <div className="flex items-center gap-3">
                    {openLive && (
                        <span className="inline-flex items-center gap-1.5" data-testid="eam-now-live">
                            <span aria-hidden="true" className="size-2 rounded-full bg-risk animate-pulse-live" />
                            <MonoLabel size="xs" tone="risk" weight="bold">Live</MonoLabel>
                        </span>
                    )}
                    {canClose && (
                        <ActionButton variant="link" size="sm" className="max-md:min-h-11" onClick={close} aria-label="Close this message">
                            Close
                        </ActionButton>
                    )}
                </div>
            </div>
            <div className="px-[18px] py-4">
                <EamDeliveryPanel key={openId} eamId={openId} entry={openEntry} headingRef={headingRef} eyebrow={false} limit={NOW_DELIVERY_ROWS} />
                {/* The whole thread, every line and who wrote it, for the same readers as the log. */}
                <EamThreadPanel key={`thread:${openId}`} eamId={openId} lines={openEntry?.lines ?? null} className="mt-5 border-t border-line-2 pt-4" />
            </div>
        </Panel>
    ) : (
        <EamQuietPanel status={firstStatus} stale={firstStale} newest={newest} sinceDay={sinceDay} prefs={fmt.prefs} now={clock} onWho={onSelect} onRetry={retryFirst} headingRef={quietRef} />
    );

    const logHeadRef = useRef<HTMLHeadingElement>(null);
    const logHeadingId = useId();
    const firstFailed = log.status === 'error' && log.rows.length === 0;
    const olderFailed = log.status === 'error' && log.rows.length > 0;
    const firstLoading = log.status === 'loading' && log.rows.length === 0;
    // Nothing sent in the window: the Now panel already says since when, so the log says only that it is empty.
    const logEmpty = log.status === 'ready' && log.page === 1 && log.rows.length === 0;

    const logNode = (
        <Panel as="section" padding="none" aria-labelledby={logHeadingId} aria-busy={log.remembered || undefined} data-testid="eam-log" className="min-w-0">
            <div className={PANEL_HEAD}>
                <h3 id={logHeadingId} ref={logHeadRef} tabIndex={-1} className={HEADING_FOCUS}>
                    <MonoLabel size="sm" tone="accent" weight="bold" className="tracking-[0.16em]">Emergency messages</MonoLabel>
                </h3>
                <span className="flex min-w-0 flex-wrap items-center justify-end gap-x-3 gap-y-1">
                    {log.remembered && <Refreshing />}
                    <MonoLabel size="xs" tone="faint" data-testid="eam-log-window">{sinceDay ? `Since ${sinceDay}` : 'Last 90 days'}</MonoLabel>
                </span>
            </div>
            {changed && log.page > 1 && (
                <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 border-b border-line-2 bg-accent-soft px-[18px] py-2 animate-rise" data-testid="eam-log-changed">
                    <span className="text-[12.5px] text-ink">The log has changed since this page was read.</span>
                    <ActionButton variant="link" size="sm" className="max-md:min-h-11" onClick={showNewest}>Show the newest</ActionButton>
                </div>
            )}
            {firstLoading && (
                <div aria-busy="true" aria-label="Loading the log" className="flex flex-col gap-3 px-[18px] py-4">
                    <span className={`${SKELETON_LINE} w-1/2`} aria-hidden="true" />
                    <span className={`${SKELETON_LINE} w-2/3`} aria-hidden="true" />
                    <span className={`${SKELETON_LINE} w-3/5`} aria-hidden="true" />
                </div>
            )}
            {firstFailed && (
                <div role="alert" className="flex flex-wrap items-center gap-x-3 gap-y-1 px-[18px] py-4 text-[12.5px] text-risk">
                    <span>Couldn&apos;t load the log.</span>
                    <ActionButton variant="link" size="sm" onClick={log.retry}>Try again</ActionButton>
                </div>
            )}
            {logEmpty && <p className="px-[18px] py-4 text-[13px] text-mute" data-testid="eam-log-empty">None sent yet.</p>}
            {!firstLoading && !firstFailed && !logEmpty && (
                <>
                    {/* A new page rises in (keyed on the page; folded under reduced motion), so a move is seen. */}
                    <div key={log.page} className="animate-rise" data-eam-log-page={log.page}>
                        <EamLogTable frame="flush" entries={log.rows} selectedId={openId} onSelect={onSelect} prefs={fmt.prefs} sinceDay={sinceDay} />
                    </div>
                    {olderFailed && (
                        <div role="status" className="flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-line-2 px-[18px] py-3 text-[12.5px] text-warn">
                            <span>Couldn&apos;t load older messages.</span>
                            <ActionButton variant="link" size="sm" onClick={log.retry}>Try again</ActionButton>
                        </div>
                    )}
                    {log.rows.length > 0 && (
                        <Pager docked
                            page={log.page}
                            pages={null}
                            hasNext={log.hasOlder}
                            busy={log.status === 'loading'}
                            refreshing={log.remembered}
                            noun="messages"
                            nounOne="message"
                            words="time"
                            onPage={(p) => (p > log.page ? log.older() : log.newer())}
                            focusRef={logHeadRef}
                            label="Emergency message pages"
                        />
                    )}
                </>
            )}
        </Panel>
    );

    return <>{children(nowNode, logNode)}</>;
}
