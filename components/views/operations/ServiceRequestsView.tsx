import React, { useState, useEffect, useLayoutEffect, useMemo, useCallback, useRef } from 'react';
import { useNow } from '../../shared/ui/surface/useNow';
import { useAuth, useFormatDate } from '../../../contexts/AuthContext';
import { useData } from '../../../contexts/DataContext';
import { useIsFetching } from '../../../contexts/useIsFetching';
import { useRequests } from '../../../contexts/RequestsContext';
import { useConfig } from '../../../contexts/ConfigContext';
import { useNavigation } from '../../../contexts/NavigationContext';
import { isRequestsTab } from '../../../lib/addressable';
import { rememberReturn, pendingReturn } from '../../../lib/requestsReturn';
import { useNotification } from '../../../contexts/NotificationContext';
import {
    ServiceRequestStatus,
    UrgencyLevel,
    type HydratedServiceRequest,
    type RequestAssessment,
} from '../../../types';
import StandingMark from '../../shared/ui/surface/StandingMark';
import RowTable, { type Column } from '../../shared/ui/surface/RowTable';
import StatusChip from '../../shared/ui/surface/StatusChip';
import TabStrip from '../../shared/ui/surface/TabStrip';
import Chip from '../../shared/ui/surface/Chip';
import { MemberAvatar, MemberPeek } from '../../shared/ui/surface/MemberChip';
import MonoLabel, { type MonoLabelTone } from '../../shared/ui/surface/MonoLabel';
import Banner from '../../shared/ui/surface/Banner';
import Provenance, { ProvenanceEmpty } from '../../shared/ui/surface/Provenance';
import ActionButton from '../../shared/ui/surface/ActionButton';
import FilterBar, { type BarFacet } from '../../shared/ui/surface/FilterBar';
import Pager from '../../shared/ui/surface/Pager';
import ModuleHeader, { type HeaderAct, type ModuleSection } from '../../shared/ui/surface/ModuleHeader';
import { usePagedRows, usePageSize } from '../../shared/ui/surface/usePagedRows';
import { grouped } from '../../shared/ui/surface/filterKit';
import { MetaFacts, type MetaFact } from '../../shared/nav/TabModuleNav';
import { cx } from '../../shared/ui/surface/cx';
import apiService from '../../../services/apiService';
import { resolveStatus, type StatusTone } from '../../../lib/statusVocabulary';
import { REQUEST_BOARD_PERMS } from '../../../lib/db/requestScope';
import {
    REQUEST_TABS,
    ALL_TAB,
    REQUEST_PAGE_SIZE,
    type RequestTab,
    type RequestPageCursor,
    requestTabs,
    countTabs,
    windowCounts,
    requestWord,
    isTerminalStatus,
    pickupLabel,
    pickupMs,
    isOverPickup,
    formatDuration,
    queuedReasonLabel,
    lastMovementEntry,
} from '../../../lib/requestStates';
import { reputationBand, bandTone, bandLabel, hasReputation, type BandTone } from '../../../lib/reputation';
import { isBoundedRead, type ProvenanceInput } from '../../../lib/provenance';
import { listProvenance } from '../../../lib/listMeta';
import { clientShownLabel, urgencyTone, type ReadingTone } from './requests/requestStyles';
import { heldView, holdList, type HeldList } from './requests/requestListModel';
import { PARTNER_PRIORITY_CHIP, priorityFirst } from '../../../lib/partnerPriority';
import { CLASSIFIED_MARK } from '../../../lib/capture/marks';
import { dialogIntent } from '../../../lib/screenPreload';

interface ServiceRequestsViewProps {
    openCreateModal: () => void;
    openAdHocModal: () => void;
    openTriageModal: (req: HydratedServiceRequest) => void;
    openDispatchModal: (req: HydratedServiceRequest) => void;
}

/** One `now` for every timed cell (Appearance: timed things take `now`); 30 s is the pickup clock's resolution. */
const QUEUE_TICK_MS = 30_000;

/** The one list a viewer without board perms holds (their own requests), named beside the title. */
const MINE_TAB = 'mine';

/**
 * The rows read PAST the window under the un-filtered list (ALL for the board; MY REQUESTS,
 * which is the row-scoped viewer's all), by the page footer's Older. View-local: a page is a
 * read the viewer asked for, not a slice the realtime hub keeps fresh, so it is keyed to the
 * window it was read from (`boundary`) and drops the moment the window's oldest row changes — a
 * refetch that lands the same boundary keeps the pages; a new boundary means the window moved
 * under them and they are read again from the new edge (a held later page keeps its copies
 * meanwhile, requestListModel).
 */
interface OlderPages {
    /** The window boundary the pages were read from: `oldestIncludedAt` + `oldestIncludedId`, as strings. */
    boundary: string;
    rows: HydratedServiceRequest[];
    /** The last page's last row, as the server stated it: the next page is everything strictly older. */
    next: RequestPageCursor | null;
    /** The last page said `hasMore: false` (or gave nothing to page from) — there is no older row to fetch. */
    exhausted: boolean;
    loading: boolean;
}

const NO_OLDER: OlderPages = { boundary: '', rows: [], next: null, exhausted: false, loading: false };

/**
 * The window's boundary as ONE string, compared by value: every realtime refetch lands a new
 * `_meta` object, and comparing identities would drop the pages on every heartbeat.
 */
const boundaryOf = (meta: { oldestIncludedAt: string | null; oldestIncludedId: string | null } | null): string =>
    meta ? `${meta.oldestIncludedAt ?? ''}\u0000${meta.oldestIncludedId ?? ''}` : '';

/** A page cursor is two non-empty strings exactly as the server sent them; anything else is not a cursor. */
const asCursor = (v: unknown): RequestPageCursor | null => {
    if (!v || typeof v !== 'object') return null;
    const { before, beforeId } = v as Record<string, unknown>;
    return typeof before === 'string' && before && typeof beforeId === 'string' && beforeId ? { before, beforeId } : null;
};

/**
 * The server's total order — `created_at desc, id desc`, the keyset both the window and every
 * page are read in. `localeCompare` on the ISO strings IS that order: PostgREST emits every
 * stamp in one zone and one shape, so the strings sort as the instants do, and the id breaks a
 * tie the same way the server does.
 */
const serverOrder = (a: HydratedServiceRequest, b: HydratedServiceRequest): number =>
    b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id);

/** The list's order: an open request the server marks Partner · priority first, then the server's order. */
const queueOrder = priorityFirst(serverOrder);

/**
 * Window ∪ older, deduped by id (the window wins — it is the fresher read), then SORTED into the
 * server's order. The realtime hub's by-id patch prepends any row the window does not hold
 * (DataContext `lwwUpsert`) — and once pages sit under the window, every paged row is such a
 * row: someone touches a 40-hour-old request and its fresh copy lands at the TOP of the window.
 * The dedupe keeps it to one row; the sort puts that row back where its stamp says it belongs.
 * The sort runs with or without pages — a row reached through the detail and touched is the
 * same prepend — so the one rule holds everywhere: the list is in the server's order.
 */
const mergeRows = (windowRows: HydratedServiceRequest[], older: readonly HydratedServiceRequest[]): HydratedServiceRequest[] => {
    const seen = new Set(windowRows.map((r) => r.id));
    return [...windowRows, ...older.filter((r) => !seen.has(r.id))].sort(serverOrder);
};

/**
 * A mono label with a tone, never a StatusChip, and its tone is lib/reputation's. Canvas 3a
 * draws it BORDER-ONLY (no fill: "NEUTRAL · 58" info, "NEW" dim on the hairline), the one shape
 * the kit Chip has no tone for — its boxed tones carry a fill, which is right for the CAUTION
 * flag beside it (the canvas fills that one) and wrong here. So the band is the canvas's span
 * on the tokens; a `Chip` outline style would fold it back into the kit.
 */
const BAND_CHIP = 'inline-flex items-center rounded-[4px] border px-[6px] py-[5px] font-mono text-[9px] font-bold uppercase tracking-[0.08em] leading-none whitespace-nowrap shrink-0';
const BAND_TONE: Record<BandTone, string> = {
    risk: 'text-risk border-risk/35',
    neutral: 'text-dim border-line-strong',
    ok: 'text-ok border-ok/35',
    info: 'text-info border-info/35',
};

/** The 22px crew disc: the lead's MemberAvatar with the chip's peek (MemberPeek), a dash when nobody holds it (the canvas's crewLead). */
const CREW_DISC = 'size-[22px] rounded-full inline-flex items-center justify-center shrink-0 font-mono text-[9px] font-bold leading-none';

/** The handle the warrant caution and a walk-in's history key on: the one typed at filing, else the account's. Never displayed as such (clientShownLabel). */
const clientHandle = (r: HydratedServiceRequest): string | undefined =>
    r.unregisteredClientRsiHandle || r.client?.rsiHandle || undefined;

/** The rows a client's history is counted over: the registered account, else the ad-hoc handle. */
const clientKey = (r: HydratedServiceRequest): string | null => {
    if (r.clientId != null) return `id:${r.clientId}`;
    const h = clientHandle(r);
    return h ? `h:${h.toLowerCase()}` : null;
};

const refOf = (r: HydratedServiceRequest): string => `REF-${(r.id.split('-')[1] ?? r.id.slice(0, 8)).toUpperCase()}`;

/**
 * The newest MOVEMENT — a row whose status differs from the row before it, by its own timestamp
 * (the order the slice arrives in is not a contract). A note is filed at the current status, so
 * the newest row is not the last movement: after Dee noted on a request Pilot accepted, the
 * line still reads "Pilot One accepted it · 35m ago", never "Dee accepted it · 2m ago".
 */
const latestMovement = (r: HydratedServiceRequest) =>
    lastMovementEntry(r.statusHistory);

/**
 * 3a's LAST MOVEMENT reads "who did what · when". The verb is the stop the entry reached, in the
 * mission log's phrasing (3b); a stop with no verb of its own reads "moved it to" + the word.
 */
const movementVerb = (status: ServiceRequestStatus): string | null => {
    switch (status) {
        case ServiceRequestStatus.Submitted: return 'filed the request';
        case ServiceRequestStatus.Triaged: return 'triaged it';
        case ServiceRequestStatus.Accepted: return 'accepted it';
        default: return null;
    }
};

const MOVE_DOT: Record<'dim' | 'warn', string> = { dim: 'bg-dim', warn: 'bg-warn' };

/** One line of the LAST MOVEMENT list: a 5px dot in the line's tone, then "text · when". */
const Movement: React.FC<{ tone?: 'dim' | 'warn'; when: React.ReactNode; children: React.ReactNode }> = ({ tone = 'dim', when, children }) => (
    <li className="flex items-start gap-2.5 text-[12px] leading-[1.4] text-mute">
        <span className={cx('mt-[6px] size-[5px] rounded-full shrink-0', MOVE_DOT[tone])} aria-hidden="true" />
        <span className="min-w-0">{children} · {when}</span>
    </li>
);

/**
 * The queue marks a client by the SERVER's per-row `assessment` (the viewer's own word for the client's subject, intel:view
 * only, never on the requester's own row): WATCH or worse, and a check that did not run (never left to read as clean).
 * Unknown, Clear and Trusted mark nothing here; the reputation band speaks for a client in good standing.
 */
type MarkedWord = 'hostile' | 'caution' | 'watch' | 'not_checked';
const MARKED_ORDER: readonly MarkedWord[] = ['hostile', 'caution', 'watch', 'not_checked'];
const MARKED_LABEL: Readonly<Record<MarkedWord, string>> = { hostile: 'Hostile', caution: 'Caution', watch: 'Watch', not_checked: 'Not checked' };
const isMarked = (a: RequestAssessment | undefined): a is MarkedWord => a !== undefined && (MARKED_ORDER as readonly string[]).includes(a);

/** The one-liner the expanded row shows. Names the word; never what is on file. */
const cautionLine = (a: MarkedWord | null): string | null =>
    (a === null || a === 'not_checked' ? null : `Intelligence has this client at ${a.toUpperCase()}`);

/** Urgency choices, the most urgent first (the order a dispatcher reaches for them). */
const URGENCY_ORDER: readonly UrgencyLevel[] = [UrgencyLevel.Critical, UrgencyLevel.High, UrgencyLevel.Medium, UrgencyLevel.Low];

/** One press of Older past the window reads at most this many server pages to fill the page it opens (4 x 50 rows). */
const MAX_READS_PER_MOVE = 4;

/** Filed and nobody has taken it: the rows Accept / Triage / Dispatch are offered on, and the pickup clock still runs. */
const waitingForCrew = (r: HydratedServiceRequest) => r.status === ServiceRequestStatus.Submitted || r.status === ServiceRequestStatus.Triaged;

type PickupTone = 'alert' | 'ok' | 'ink' | 'dim';
const PICKUP_TONE: Record<PickupTone, string> = { alert: 'text-alert', ok: 'text-ok', ink: 'text-ink-2', dim: 'text-dim' };
/** The urgency word's hue on the phone line: urgencyTone's ladder, the chip's. */
const URGENCY_TEXT: Partial<Record<ReadingTone, string>> = { risk: 'text-risk', alert: 'text-alert', warn: 'text-warn', info: 'text-info' };

/**
 * The PICKUP reading, once for the cell and the phone line. A closed request nobody accepted has no pickup (the clock
 * never stopped, so it is not a number). Once accepted the clock has stopped: the pickup IS a number, the one the
 * detail's FACTS shows, never "left". A clock still running is a state: inside the target ok, past it alert.
 */
const pickupReading = (r: HydratedServiceRequest, now: number): { cell: string; line: string | null; tone: PickupTone } => {
    if (isTerminalStatus(r.status) && !r.acceptedAt) return { cell: '·', line: null, tone: 'dim' };
    const over = isOverPickup(r, now);
    if (r.acceptedAt) {
        const ms = pickupMs(r, now);
        return ms === null
            ? { cell: '·', line: null, tone: 'dim' }
            : { cell: formatDuration(ms), line: `picked up in ${formatDuration(ms)}`, tone: over ? 'alert' : 'ink' };
    }
    const label = pickupLabel(r, now);
    if (label === '·') return { cell: label, line: null, tone: 'dim' };
    return { cell: label, line: over ? label : `${label} to pickup`, tone: over ? 'alert' : 'ok' };
};

/**
 * A state's rows as the provenance line names them ("Showing 21 of 61 open requests"), and the state's own empty line.
 * All and a row-scoped viewer's one list keep the queue's first line: there, nothing at all has been filed yet.
 */
const STATE_WORDS: Record<string, { many: string; one: string; empty: string }> = {
    open: { many: 'open requests', one: 'open request', empty: 'Nothing here yet. New requests land here as clients file them.' },
    needs_triage: { many: 'requests needing triage', one: 'request needing triage', empty: 'Nothing needs triage right now.' },
    accepted: { many: 'accepted requests', one: 'accepted request', empty: 'No accepted requests right now.' },
    en_route: { many: 'requests en route', one: 'request en route', empty: 'No crew is en route right now.' },
    queued: { many: 'queued requests', one: 'queued request', empty: 'Nothing is queued right now.' },
    closed_today: { many: 'requests closed today', one: 'request closed today', empty: 'Nothing closed today.' },
    [ALL_TAB]: { many: 'requests', one: 'request', empty: 'Nothing here yet. New requests land here as clients file them.' },
    [MINE_TAB]: { many: 'requests', one: 'request', empty: 'Nothing here yet. Requests you file or crew land here.' },
};

/** Neutral (Stood down) is the quiet dim. */
const RAIL: Readonly<Record<StatusTone, string>> = Object.freeze({
    ok: 'bg-ok', warn: 'bg-warn', risk: 'bg-risk', alert: 'bg-alert', info: 'bg-info', neutral: 'bg-dim', accent: 'bg-accent',
});
const RAIL_WORD: Readonly<Record<StatusTone, MonoLabelTone>> = Object.freeze({
    ok: 'ok', warn: 'warn', risk: 'risk', alert: 'alert', info: 'info', neutral: 'dim', accent: 'accent',
});

/** The state tabs' panel (the list under them), named by the selected tab. */
const STATE_TABS_ID = 'requests-state';

/** A harness with no address keeps the tab in the list alone. */
const keepTabHere = (): void => undefined;

const ServiceRequestsView: React.FC<ServiceRequestsViewProps> = ({
    openCreateModal,
    openAdHocModal,
    openTriageModal,
    openDispatchModal,
}) => {
    const { currentUser, hasPermission } = useAuth();
    const fmt = useFormatDate();
    const { hydratedServiceRequests } = useData();
    const requestsSyncing = useIsFetching('service_requests');
    const { requestCounts, requestsMeta, acceptRequest } = useRequests();
    const { serviceTypes } = useConfig();
    // The state tab is a place, so it lives in the address (`tab=accepted`; Open is the bare view) and a switch is a
    // history step; the one correction on arrival replaces the entry. A test harness may hold no address (the defaults
    // keep the tab here alone).
    const { viewRequestDetails, selectedRequest, requestsTab = null, switchRequestsTab = keepTabHere, replaceRequestsTab = keepTabHere } = useNavigation();
    const { addToast } = useNotification();

    // Perm-derived, never the role tier: the same predicate the server scopes rows by.
    const isBoardViewer = REQUEST_BOARD_PERMS.some((p) => hasPermission(p));
    const canSeeReports = hasPermission('intel:view');

    const now = useNow(QUEUE_TICK_MS);

    const defaultTab = isBoardViewer ? 'open' : MINE_TAB;
    // The tab the address names, for a viewer who has the state tabs (a viewer with none stays on their own).
    const addressed: string = isBoardViewer && requestsTab !== null ? requestsTab : defaultTab;
    // A return to the request this list opened lands where the reader was (lib/requestsReturn.ts; read once, on mount;
    // StrictMode keeps the state across its second mount, so the effect below may clear the slot without losing the
    // answer). History replayed onto the list (Back, Forward, a jump of several entries) lands on the tab its entry names:
    // the remembered place stands only on that tab.
    const [returnTo] = useState(() => {
        const to = pendingReturn();
        if (to === null || to.id !== selectedRequest?.id) return null;
        return to.replayed && to.tab !== addressed ? null : to;
    });
    useEffect(() => { rememberReturn(null); }, []);
    // A return to the list keeps where the reader was first; else the address; else the first tab.
    const [tab, setTab] = useState<string>(() => (
        returnTo && (isBoardViewer ? returnTo.tab !== MINE_TAB : returnTo.tab === MINE_TAB) ? returnTo.tab : addressed
    ));
    // Back, Forward or a followed link names another tab while the list is open: the list follows the address.
    const [lastAddressed, setLastAddressed] = useState(addressed);
    if (addressed !== lastAddressed) {
        setLastAddressed(addressed);
        setTab(addressed);
    }
    // The address says the tab on screen (a return to the list, or a tab this viewer has none of, is put right once).
    // Once, on arrival: every later switch writes its own (selectTab).
    const arrivedRef = useRef(false);
    useEffect(() => {
        if (arrivedRef.current) return;
        arrivedRef.current = true;
        const want = isBoardViewer && tab !== defaultTab && isRequestsTab(tab) ? tab : null;
        if (want !== requestsTab) replaceRequestsTab(want);
    }, [isBoardViewer, tab, defaultTab, requestsTab, replaceRequestsTab]);
    const [searchTerm, setSearchTerm] = useState('');
    const [urgency, setUrgency] = useState<string | null>(null);
    const [service, setService] = useState<string | null>(null);
    const [assessment, setAssessment] = useState<MarkedWord | null>(null);
    const [expandedKey, setExpandedKey] = useState<string | null>(null);
    const [accepting, setAccepting] = useState<string | null>(null);
    const [pageSize, setPageSize] = usePageSize('dispatch.requests');
    const headRef = useRef<HTMLHeadingElement>(null);
    const rootRef = useRef<HTMLDivElement>(null);

    // ── Paging past the window (the ALL tab). The pages are DERIVED against the live boundary:
    // a store whose boundary no longer matches the window's is read as no pages at all — no
    // effect, no set-state-in-render, and a page that lands after the window moved is dropped
    // by the same comparison (the functional update below checks the boundary it was read for). ──
    const [older, setOlder] = useState<OlderPages>(NO_OLDER);
    const boundary = boundaryOf(requestsMeta);
    const pages = older.boundary === boundary ? older : NO_OLDER;
    // The boundary an Older read is checked against when it lands (read in the callback, never in render).
    const boundaryRef = useRef(boundary);
    useLayoutEffect(() => { boundaryRef.current = boundary; });

    // The list every count, band and filter reads: the window, then the pages under it.
    const rows = useMemo(() => mergeRows(hydratedServiceRequests ?? [], pages.rows), [hydratedServiceRequests, pages.rows]);
    const liveById = useMemo(() => new Map(rows.map((r) => [r.id, r])), [rows]);

    // The SERVICE cell's glyph is the org's own icon for the type (the detail's header uses the same lookup).
    const serviceIcons = useMemo(() => new Map(serviceTypes.map((t) => [t.name, t.icon])), [serviceTypes]);

    // ── Caution: the server's word on the row, gated on the PERM as the server gates it (the mirror), and never on
    // the requester's own row. ──
    const cautionFor = useCallback((r: HydratedServiceRequest): MarkedWord | null => {
        if (!canSeeReports || (currentUser && r.clientId === currentUser.id)) return null;
        return isMarked(r.assessment) ? r.assessment : null;
    }, [currentUser, canSeeReports]);

    // ── Reputation: NEW until there is history with this org — another loaded row for the same
    // client that reached a close. Counted over the loaded slice, stated as such. ──
    const terminalByClient = useMemo(() => {
        const m = new Map<string, number>();
        for (const r of rows) {
            if (!isTerminalStatus(r.status)) continue;
            const k = clientKey(r);
            if (k) m.set(k, (m.get(k) ?? 0) + 1);
        }
        return m;
    }, [rows]);

    // A board reader's row carries the server's answer over the org's every request (`clientHasHistory`), so a returning
    // client whose closes fell out of the window is not NEW. The loaded slice still counts (a close since the window was
    // read). A row the server could not tell (null) and the slice cannot vouch for is null: no band at all, since NEW
    // over a cut window would be a confident answer to "could not tell".
    const hasHistoryFor = useCallback((r: HydratedServiceRequest): boolean | null => {
        if (r.clientHasHistory === true) return true;
        const k = clientKey(r);
        const others = k ? (terminalByClient.get(k) ?? 0) - (isTerminalStatus(r.status) ? 1 : 0) : 0;
        if (others > 0) return true;
        return r.clientHasHistory === null ? null : false;
    }, [terminalByClient]);

    // ── Counts: derived from the rows the tabs would show; the server's head counts only when the list is
    // capped, because then the rows cannot vouch for the total (honest under the cap). ──
    const { rows: derivedCounts, counts: vouchedCounts } = useMemo(() => windowCounts(rows, now, requestsMeta, requestCounts), [rows, now, requestsMeta, requestCounts]);
    const saturated = requestsMeta?.saturated === true;
    // The server's head counts, as before, for "is there more" and the un-filter's total.
    const counts = (saturated ? vouchedCounts : null) ?? derivedCounts;
    // The head counts VOUCH for the viewer's scope only when the window reached its own cap: a window cut short by the
    // viewer's responder scope (lib/db.ts getRequestsState) was counted under that same cut, so its count is no total.
    const windowFull = requestsMeta !== null && requestsMeta.returned >= requestsMeta.cap;

    // ALL is the seventh, last state for the board; a row-scoped viewer's one list is their all.
    // Both are the un-filter: every loaded row, and the one place Older reads past the window.
    const unfiltered = !isBoardViewer || tab === ALL_TAB;

    // Is there more? Never a live client-side length against a server snapshot: the realtime hub grows the window by
    // every request other people file (a by-id prepend) WITHOUT relanding counts or _meta, so `rows.length <
    // counts.all` goes false while the server still holds older rows — Older vanishes and the footer reads rows >
    // total. Before any page the two numbers the SAME fetch returned are compared (`_meta.returned` against
    // `counts.all`, no drift between them); once a page has landed the server's own `hasMore` (`!exhausted`) is the
    // authority, and `pages.next` is its cursor. Counts the server could not read vouch for nothing: a cut window then
    // holds more until a page says it does not.
    const hasMore = saturated && !pages.exhausted && (pages.next !== null || requestCounts === null || (requestsMeta?.returned ?? 0) < counts.all);
    const canReadOlder = unfiltered && hasMore;
    // The read is the viewer's whole scope: the window was not cut, or the server said nothing older exists.
    const complete = !saturated || pages.exhausted;
    // Over a cut window, the server's per-state counts stand in for the rows only when they cover the scope.
    const serverCounts = !complete && requestCounts !== null && windowFull ? requestCounts : null;

    // The un-filter's total: never a number below what is loaded, and once the server said nothing
    // older exists the loaded rows ARE the total — the count was a snapshot, the page is the read.
    const displayTotal = pages.exhausted ? rows.length : Math.max(counts.all, rows.length);
    const totalKnown = !saturated || pages.exhausted || requestCounts !== null;

    // ── The filters: the state row (the board's), then search, urgency, service and assessment, each
    // read over the rows the state row leaves. `skip` leaves one facet out, for that facet's own counts. ──
    const q = searchTerm.trim().toLowerCase();
    const inTab = useCallback((r: HydratedServiceRequest) => !isBoardViewer || tab === ALL_TAB || requestTabs(r, now).includes(tab as RequestTab), [isBoardViewer, tab, now]);
    const keep = useCallback((r: HydratedServiceRequest, skip?: 'urgency' | 'service' | 'assessment'): boolean => {
        if (skip !== 'urgency' && urgency !== null && r.urgency !== urgency) return false;
        if (skip !== 'service' && service !== null && r.serviceType !== service) return false;
        if (skip !== 'assessment' && assessment !== null && cautionFor(r) !== assessment) return false;
        if (q) {
            // What the row shows: a deleted account is found as "Former member N", not by the handle typed at filing.
            return clientShownLabel(r).toLowerCase().includes(q)
                || r.id.toLowerCase().includes(q)
                || refOf(r).toLowerCase().includes(q)
                || r.location.toLowerCase().includes(q)
                || r.description.toLowerCase().includes(q);
        }
        return true;
    }, [urgency, service, assessment, cautionFor, q]);

    const tabRows = useMemo(() => rows.filter(inTab), [rows, inTab]);
    const visibleRows = useMemo(() => tabRows.filter((r) => keep(r)).sort(queueOrder), [tabRows, keep]);
    const narrowing = q !== '' || urgency !== null || service !== null || assessment !== null;
    const showAssessment = isBoardViewer && canSeeReports;

    // ── The page hold: page 1 is live; a later page holds still (requestListModel). ──
    const listKey = [tab, urgency ?? '', service ?? '', assessment ?? '', q].join('\u0000');
    // The list an Older read was pressed on: a read that lands after the filters or the size changed opens nothing.
    const pressRef = useRef({ listKey, pageSize });
    useLayoutEffect(() => { pressRef.current = { listKey, pageSize }; });
    // A press that read older requests and found none for this list says so, beside the footer.
    const [olderNote, setOlderNote] = useState<{ key: string; text: string } | null>(null);
    const [held, setHeld] = useState<HeldList<HydratedServiceRequest> | null>(null);
    if (held !== null && (held.key !== listKey || held.size !== pageSize)) setHeld(null);
    const holding = held !== null && held.key === listKey && held.size === pageSize;
    const view = useMemo(
        () => (holding && held ? heldView(held, visibleRows, liveById, queueOrder) : { rows: visibleRows, arrived: 0, changed: false }),
        [holding, held, visibleRows, liveById],
    );
    const paged = usePagedRows(view.rows, pageSize, listKey);
    // Moving off page 1 holds the list as it stands; coming back lets it go.
    if (paged.page > 1 && !holding) setHeld(holdList(view.rows, listKey, pageSize));
    else if (paged.page === 1 && held !== null) setHeld(null);

    // ── Back on the list from the request it opened: the state the reader was on (above), then the page that holds the
    // request now, else the page they were on. Once, as soon as the rows are in; never for a request opened elsewhere. ──
    const [landing, setLanding] = useState(returnTo !== null);
    if (landing && returnTo !== null && rows.length > 0) {
        setLanding(false);
        const at = view.rows.findIndex((r) => r.id === returnTo.id);
        const to = at >= 0 ? Math.floor(at / pageSize) + 1 : Math.min(returnTo.page, paged.pages);
        if (to > 1) paged.setPage(to);
    }
    // Opening a request from the list remembers where the reader was, for the way back.
    const openRequest = (r: HydratedServiceRequest) => {
        rememberReturn({ id: r.id, tab, page: paged.page });
        viewRequestDetails(r);
    };

    // A tab pressed (a click, Enter or Space) is a history step; a tab reached by an arrow key, Home or End swaps the entry
    // in place, so walking the strip from the keyboard is not a step per tab passed.
    const selectTab = (key: string, inPlace = false) => {
        setTab(key);
        setExpandedKey(null);
        const to = isBoardViewer && key !== defaultTab && isRequestsTab(key) ? key : null;
        if (inPlace) replaceRequestsTab(to);
        else switchRequestsTab(to);
    };
    const clearAll = () => {
        setSearchTerm('');
        setUrgency(null);
        setService(null);
        setAssessment(null);
        setExpandedKey(null);
    };
    // The empty list's own way out: the search and the facets come off, the state stays, and the reader starts again at
    // the search (the link that was pressed is gone).
    const clearNarrowing = () => {
        setSearchTerm('');
        setUrgency(null);
        setService(null);
        setAssessment(null);
        rootRef.current?.querySelector<HTMLInputElement>('input[type="search"]')?.focus();
    };

    // ── Older past the window: read server pages until the page asked for is full (or the server
    // has nothing older), at most MAX_READS_PER_MOVE a press, then open it. A short page with more
    // under it fills in place rather than being stepped over. ──
    const readOlder = useCallback(async (to: number) => {
        if (pages.loading) return;
        // The first page starts at the window's oldest row; every page after at the last page's last row.
        let cursor: RequestPageCursor | null = pages.next ?? (requestsMeta?.oldestIncludedAt && requestsMeta.oldestIncludedId
            ? { before: requestsMeta.oldestIncludedAt, beforeId: requestsMeta.oldestIncludedId }
            : null);
        if (!cursor) return;
        const readFor = boundary;
        const keyAt = listKey;
        const sizeAt = pageSize;
        const narrowedAt = narrowing;
        const need = to * pageSize;
        // Two sets, two jobs. The STORE keeps every row a page brings that the store does not hold yet, even one the
        // screen already shows: a row the window holds only by a realtime patch, or a held page's copy of a row whose
        // page dropped when the window moved, is otherwise read past and never kept (the cursor moves on beyond it).
        // The SCREEN set counts what the press adds to this list, so the page it opens is judged on new rows only.
        const stored = new Set<string>(pages.rows.map((r) => r.id));
        const onScreen = new Set<string>(view.rows.map((r) => r.id));
        const fresh: HydratedServiceRequest[] = [];
        let have = view.rows.length;
        let scanned = 0;
        let next: RequestPageCursor | null = pages.next;
        let more = true;
        setOlder({ ...pages, boundary: readFor, loading: true });
        setOlderNote(null);
        let failed: unknown = null;
        try {
            for (let i = 0; i < MAX_READS_PER_MOVE && more && have < need && cursor; i += 1) {
                const from: RequestPageCursor = cursor;
                const page: unknown = await apiService.getRequestsPage(from, REQUEST_PAGE_SIZE);
                const body = (page && typeof page === 'object' ? page : {}) as { requests?: unknown; _meta?: unknown };
                const incoming = (Array.isArray(body.requests) ? body.requests : []) as HydratedServiceRequest[];
                const meta = (body._meta && typeof body._meta === 'object' ? body._meta : {}) as { hasMore?: unknown; next?: unknown };
                const after = asCursor(meta.next);
                // Exhausted unless the server says there is more AND gives a row to page from that is
                // not the row we just asked from — a page with nothing to continue from, or one that
                // echoes its own cursor, cannot advance and would re-read the same page on every press.
                const advances: boolean = after !== null && !(after.before === from.before && after.beforeId === from.beforeId);
                more = meta.hasMore === true && advances;
                scanned += incoming.length;
                for (const r of incoming) {
                    if (!stored.has(r.id)) {
                        stored.add(r.id);
                        fresh.push(r);
                    }
                    if (onScreen.has(r.id)) continue;
                    onScreen.add(r.id);
                    if (inTab(r) && keep(r)) have += 1;
                }
                next = after;
                cursor = more ? after : null;
            }
        } catch (err) {
            failed = err;
        }
        // What was read before a failure is kept; the cursor is the last page that landed.
        setOlder((prev) => {
            if (prev.boundary !== readFor) return prev;
            const known = new Set(prev.rows.map((r) => r.id));
            return { boundary: readFor, rows: [...prev.rows, ...fresh.filter((r) => !known.has(r.id))], next, exhausted: failed === null && !more, loading: false };
        });
        if (failed !== null) {
            addToast('Older requests did not load', null, '', { variant: 'error', description: failed instanceof Error ? failed.message : 'Try again.' });
            return;
        }
        // The page opens only on the list it was pressed for: a state, a search or a size picked while the read was out
        // keeps the reader where they now are.
        const same = boundaryRef.current === readFor && pressRef.current.listKey === keyAt && pressRef.current.pageSize === sizeAt;
        if (!same) return;
        if (have > (to - 1) * sizeAt) {
            paged.setPage(to);
            return;
        }
        // Nothing new for this list: say so, rather than a press that changes nothing.
        setOlderNote({
            key: keyAt,
            text: more
                ? `None of the next ${grouped(scanned)} older requests match.`
                : narrowedAt ? 'No older request matches.' : 'There are no older requests.',
        });
    }, [pages, requestsMeta, boundary, listKey, pageSize, narrowing, view.rows, inTab, keep, addToast, paged]);

    const onPage = (to: number) => {
        if (to <= paged.pages) paged.setPage(to);
        else if (canReadOlder) void readOlder(to);
    };

    // ── Facet counts: each choice counts the rows it would leave, with every other filter applied. ──
    const facetCounts = useMemo(() => {
        const byUrgency = new Map<string, number>();
        const byService = new Map<string, number>();
        let urgencyAny = 0;
        let serviceAny = 0;
        const byAssessment = new Map<MarkedWord, number>();
        let assessmentAny = 0;
        for (const r of tabRows) {
            if (keep(r, 'urgency')) { urgencyAny += 1; byUrgency.set(r.urgency, (byUrgency.get(r.urgency) ?? 0) + 1); }
            if (keep(r, 'service')) { serviceAny += 1; byService.set(r.serviceType, (byService.get(r.serviceType) ?? 0) + 1); }
            if (keep(r, 'assessment')) {
                assessmentAny += 1;
                const a = cautionFor(r);
                if (a) byAssessment.set(a, (byAssessment.get(a) ?? 0) + 1);
            }
        }
        return { byUrgency, byService, urgencyAny, serviceAny, byAssessment, assessmentAny };
    }, [tabRows, keep, cautionFor]);

    // ── Gates — per control (hide, don't disable). Triage stays open on a TRIAGED row: a
    // re-triage (a new urgency) is admitted by the ladder and offered by the detail, so the
    // queue offers it too — the two surfaces agree. Nothing is offered once a crew holds it. ──
    const openForCrew = waitingForCrew;
    const canAccept = (r: HydratedServiceRequest) => hasPermission('request:accept') && openForCrew(r);
    const canTriage = (r: HydratedServiceRequest) => hasPermission('request:triage') && openForCrew(r);
    const canDispatch = (r: HydratedServiceRequest) => hasPermission('request:dispatch') && openForCrew(r);

    const handleAccept = async (r: HydratedServiceRequest) => {
        if (accepting || !currentUser) return;
        setAccepting(r.id);
        try {
            await acceptRequest(r.id, currentUser.id);
            openRequest(r);
        } catch (err) {
            // The context rolled the paint back (the row snaps to whoever got there first);
            // the member is told why, here, since nothing else on this surface catches it.
            addToast('The request was not accepted', null, '', { variant: 'error', description: err instanceof Error ? err.message : 'Try again.' });
        } finally {
            setAccepting(null);
        }
    };

    // The canvas's tracks (118 · 1.3fr · 1.9fr · 1fr · 86 · 96 · 92 · 60), with a floor on each
    // elastic track so a cell truncates before the table scrolls. PICKUP is a FIXED 140px, wide enough
    // for the longest reading ("+10d 16h over pickup"): a numeric cell is never cut, and a track sized
    // by its content would size per row (each row is its own grid), so a late request's row would push
    // its columns out of line with the rest. On a phone the row is the pair that identifies it —
    // STATUS over SERVICE (`phone`), not the kit's default first-and-last, which read "● NEEDS TRIAGE
    // / 1h 10m" and named nothing.
    const columns = useMemo<readonly Column<HydratedServiceRequest>[]>(() => [
        {
            key: 'status',
            header: 'Status',
            width: '118px',
            phone: true,
            render: (r) => {
                const word = requestWord(r);
                const tone = resolveStatus(word).tone;
                return (
                    <span className="flex items-center gap-2.5 min-w-0" data-status={word} data-rail={tone}>
                        <span className={cx('h-[22px] w-1 shrink-0 rounded-full', RAIL[tone])} aria-hidden="true" />
                        <span className="flex flex-col gap-1.5 min-w-0">
                            <MonoLabel size="xs" weight="bold" tone={RAIL_WORD[tone]} className="tracking-[0.1em] whitespace-nowrap">{word}</MonoLabel>
                            <MonoLabel size="xs" tone="dim" className="truncate">{refOf(r)}</MonoLabel>
                        </span>
                    </span>
                );
            },
        },
        {
            key: 'service',
            header: 'Service',
            width: 'minmax(120px,1.3fr)',
            phone: true,
            render: (r) => {
                const pickup = pickupReading(r, now);
                return (
                    <span className="flex flex-col gap-1 min-w-0">
                        <span className="flex items-center gap-2.5 min-w-0">
                            {/* The glyph is the org's accent (the canvas's iconColor), the same reading the client home's picked card uses. */}
                            <i className={cx('fa-solid text-[12px] text-accent w-[15px] text-center shrink-0', serviceIcons.get(r.serviceType) ?? 'fa-circle-question')} aria-hidden="true" />
                            <span className="truncate text-ink font-semibold">{r.serviceType}</span>
                        </span>
                        {/* Below md the URGENCY and PICKUP columns are folded away: the row says them here, in their own
                            hues, then the place, so a Critical or late request is seen without opening it. A long place
                            is what the line cuts, never the pickup. */}
                        <span className="md:hidden truncate text-[11.5px] leading-[1.3] text-mute" data-phone-line="">
                            <span className={cx('font-semibold', URGENCY_TEXT[urgencyTone(r.urgency)] ?? 'text-ink-2')}>{r.urgency}</span>
                            {pickup.line && <>{' · '}<span className={cx('font-semibold', PICKUP_TONE[pickup.tone])}>{pickup.line}</span></>}
                            {' · '}{r.location}
                        </span>
                    </span>
                );
            },
        },
        {
            key: 'client',
            header: 'Client',
            width: 'minmax(180px,1.9fr)',
            render: (r) => {
                const c = cautionFor(r);
                const isOwner = currentUser?.id === r.clientId;
                // The server sends a client's score only for a filer on the Client role: no score
                // is a member who filed, and they get no band.
                const showBand = !!r.client && !isOwner && hasReputation(r.client.reputation);
                const hist = showBand ? hasHistoryFor(r) : false;
                const band = showBand && hist !== null ? reputationBand(r.client?.reputation, hist) : null;
                return (
                    <span className="flex items-center gap-2 min-w-0">
                        <span className="font-mono text-[12.5px] text-ink-2 truncate">{clientShownLabel(r)}</span>
                        {band && (
                            <span className={cx(BAND_CHIP, BAND_TONE[bandTone(band)])} data-band={band}>{bandLabel(r.client?.reputation, hist === true)}</span>
                        )}
                        {r.partnerPriority && <Chip size="sm" tone="accent" className="shrink-0" data-partner-priority="">{PARTNER_PRIORITY_CHIP}</Chip>}
                        {/* The Intelligence directions (vignette 04): the person's line carries their name and history with us; the file
                            sits apart from it, after a rule, behind the subject's square tile, never on the person like a rank. */}
                        {c && (
                            <span className="flex shrink-0 items-center gap-1.5 border-l border-line-2 pl-2" data-on-file="">
                                <span aria-hidden="true" className="inline-flex size-[18px] shrink-0 items-center justify-center rounded-[4px] border border-line bg-well text-[9.5px] text-mute"><i className="fa-solid fa-user" /></span>
                                <StandingMark standing={c === 'not_checked' ? null : c} size="sm" className="shrink-0" data-assessment={c} {...CLASSIFIED_MARK} />
                            </span>
                        )}
                    </span>
                );
            },
        },
        {
            key: 'location',
            header: 'Location',
            width: 'minmax(110px,1fr)',
            hideBelow: 'lg',
            render: (r) => <span className="truncate text-mute">{r.location}</span>,
        },
        {
            key: 'urgency',
            header: 'Urgency',
            width: '86px',
            hideBelow: 'md',
            // Below md the service cell's phone line says it, so the open row does not say it twice.
            inRegion: false,
            // One ladder for every surface (requestStyles.urgencyTone): the detail's FACTS cell and
            // the mission log read the same function, so a High row is one hue everywhere.
            render: (r) => <Chip size="sm" tone={urgencyTone(r.urgency)}>{r.urgency}</Chip>,
        },
        {
            key: 'crew',
            header: 'Crew',
            width: '96px',
            // Crew and Age give way below xl so PICKUP, the column a dispatcher works from, always fits (both reappear
            // in the open row there).
            hideBelow: 'xl',
            render: (r) => {
                const n = r.assignedMembers.length;
                const lead = r.leadResponder ?? r.assignedMembers.find((m) => m.id === r.leadResponderId);
                const others = lead ? n - 1 : n;
                return (
                    <span className="flex items-center gap-1.5 min-w-0">
                        {lead ? (
                            <MemberPeek userId={lead.id} title={lead.name} now={now}><MemberAvatar person={lead} size={22} label={lead.name} now={now} /></MemberPeek>
                        ) : (
                            <span aria-hidden="true" className={cx(CREW_DISC, 'text-dim')}>·</span>
                        )}
                        {n === 0
                            ? <MonoLabel size="xs" tone="dim">unassigned</MonoLabel>
                            : others > 0 && <MonoLabel size="xs" tone="dim">+{others}</MonoLabel>}
                    </span>
                );
            },
        },
        {
            key: 'pickup',
            header: 'Pickup',
            width: '140px',
            numeric: true,
            hideBelow: 'md',
            inRegion: false,
            render: (r) => {
                const pickup = pickupReading(r, now);
                return <span className={cx('text-[11px]', pickup.tone !== 'dim' && 'font-semibold', PICKUP_TONE[pickup.tone])}>{pickup.cell}</span>;
            },
        },
        {
            key: 'age',
            header: 'Age',
            width: '60px',
            numeric: true,
            hideBelow: 'xl',
            render: (r) => {
                const filed = Date.parse(r.createdAt);
                return <span className="text-[11px] text-dim">{Number.isFinite(filed) ? formatDuration(Math.max(0, now - filed)) : '·'}</span>;
            },
        },
    ], [now, cautionFor, hasHistoryFor, currentUser, serviceIcons]);

    const renderExpanded = (r: HydratedServiceRequest) => {
        const caution = cautionLine(cautionFor(r));
        const word = requestWord(r);
        // The second movement line the canvas shows on a row nobody has taken: what it is waiting on.
        const waiting = word === 'Queued' ? queuedReasonLabel(r.queuedReason) : word === 'Needs triage' ? 'Nobody has triaged it' : null;
        // The who, the verb and the when all come from the MOVEMENT row, never the newest note.
        const last = latestMovement(r);
        const lastAt = last ? Date.parse(last.updatedAt) : Number.NaN;
        const verb = last ? movementVerb(last.status) : null;
        const who = last?.updatedBy?.name ?? (last?.status === ServiceRequestStatus.Submitted ? 'The client' : 'System');
        return (
            <div className="grid grid-cols-1 md:grid-cols-[minmax(0,1.7fr)_minmax(0,1fr)] gap-x-6 gap-y-4">
                <div className="min-w-0">
                    <MonoLabel as="h3" size="xs" tone="accent">What they said</MonoLabel>
                    {/* Verbatim, forever (3d): no trim, no clamp, no edit. */}
                    <p className="mt-2.5 text-[13.5px] leading-[1.7] text-ink-2 whitespace-pre-wrap break-words text-pretty">{r.description}</p>
                    <div className="mt-4 flex flex-wrap gap-2">
                        <ActionButton size="sm" icon={<i className="fa-solid fa-arrow-right text-[10px]" />} onClick={() => openRequest(r)}>Open request</ActionButton>
                        {/* Accept is the affirming secondary (the canvas's ok-outlined button), so it never reads as one more ghost beside Triage and Dispatch. */}
                        {canAccept(r) && (
                            <ActionButton size="sm" variant="ok" loading={accepting === r.id} onClick={() => { void handleAccept(r); }}>Accept</ActionButton>
                        )}
                        {canTriage(r) && (
                            <ActionButton size="sm" variant="ghost" onClick={() => openTriageModal(r)} {...dialogIntent('triage')}>Triage</ActionButton>
                        )}
                        {canDispatch(r) && (
                            <ActionButton size="sm" variant="ghost" onClick={() => openDispatchModal(r)} {...dialogIntent('dispatch')}>Dispatch</ActionButton>
                        )}
                    </div>
                </div>
                <div className="min-w-0 flex flex-col gap-3.5">
                    <div>
                        <MonoLabel as="h3" size="xs" tone="accent">Last movement</MonoLabel>
                        <ul className="mt-2.5 flex flex-col gap-2">
                            {last ? (
                                <Movement when={(
                                    <span title={Number.isFinite(lastAt) ? fmt(last.updatedAt) : undefined}>
                                        {Number.isFinite(lastAt) ? `${formatDuration(Math.max(0, now - lastAt))} ago` : '·'}
                                    </span>
                                )}>
                                    {last.updatedBy ? <MemberPeek userId={last.updatedBy.id} now={now}>{who}</MemberPeek> : who} {verb ?? (
                                        <>moved it to <StatusChip word={requestWord({ status: last.status, queuedReason: last.status === ServiceRequestStatus.Submitted ? r.queuedReason : null })} size="sm" dot /></>
                                    )}
                                </Movement>
                            ) : (
                                <li className="text-[12px] leading-[1.4] text-mute">No movement recorded.</li>
                            )}
                            {waiting && <Movement tone="warn" when="still waiting">{waiting}</Movement>}
                        </ul>
                    </div>
                    {/* Intelligence's word on a client is rule 1: a block in a report's picture. */}
                    {caution && (
                        <div {...CLASSIFIED_MARK}>
                            <Banner tone="risk" variant="boxed" icon={<i className="fa-solid fa-triangle-exclamation text-[11px]" />} title={caution} />
                        </div>
                    )}
                </div>
            </div>
        );
    };

    // Until a page is loaded it is the WINDOW's provenance (the cap, the rows that came back, the
    // oldest of them). Once pages sit under the window it describes the LOADED set instead — the
    // count, the known total, and the oldest row actually on screen — because "requests older
    // than <the window's oldest> are not included" would be false the moment a page landed (never
    // a claim the screen contradicts). Once the server has said nothing older exists
    // (`pages.exhausted`) the read is COMPLETE and the line renders nothing, however far ahead a
    // stale count sits — "older than … are not included" would be a claim the server just
    // contradicted. That holds for an empty first page too.
    const pagesIn = pages.rows.length > 0;
    const whose: "the org's" | 'your' = isBoardViewer ? "the org's" : 'your';
    // The queue has no range control; Older on the un-filtered list is the one way to older rows.
    // There the page footer IS the remedy, directly above the line, so the remedy sentence is empty
    // (lib/provenance: an empty remedy prints no sentence; the headline still discloses the bound).
    // The six states keep the pointer to All.
    const remedy = unfiltered ? '' : 'Older requests are under All.';
    const stateWords = STATE_WORDS[tab] ?? STATE_WORDS[ALL_TAB];
    const windowProvenance: ProvenanceInput | null = !saturated || !requestsMeta || pages.exhausted
        ? null
        : !unfiltered
            // A state over a cut window: the rows it holds of the state's own count (when the server's count covers the
            // scope), never the window's ceiling, which is no figure of this list.
            ? {
                scope: 'partial',
                counted: tabRows.length,
                of: serverCounts ? serverCounts[tab as RequestTab] : null,
                what: stateWords.many,
                whatOne: stateWords.one,
                oldest: pagesIn ? pages.rows[pages.rows.length - 1].createdAt : requestsMeta.oldestIncludedAt ?? undefined,
                whose,
                remedy,
            }
            : pagesIn
            ? {
                scope: 'partial',
                counted: rows.length,
                of: totalKnown ? displayTotal : null,
                what: 'requests',
                oldest: pages.rows[pages.rows.length - 1].createdAt,
                whose,
                remedy,
            }
            // Before any page, the window's own meta through the one rule (lib/listMeta.ts
            // listProvenance): `limit` rides only when the window reached its cap. A row-scoped
            // viewer's window can be saturated BELOW its cap (their responder list hit its own
            // cap, lib/db.ts getRequestsState); with `limit` there the kit read `counted <
            // limit` as complete and the line never showed.
            : listProvenance(requestsMeta, { what: 'requests', whose, remedy });
    // The bounded empty ("Nothing found in what we looked at") is for a read that IS bounded; with
    // every page in, a search that matches nothing may say so plainly.
    const provenance = windowProvenance && isBoundedRead(windowProvenance) ? windowProvenance : null;

    // ── The page footer (never a total the read cannot vouch for). The un-filtered list with nothing
    // narrowing it counts to the server's total (never below the rows loaded) when that count covers
    // the scope; any other list states its size (the live list's, a held page included) only once the
    // read is complete. While Older can still read past the window the last page is not known, so the
    // footer says "Page 3" and keeps Older; a list whose end the read cannot vouch for says neither
    // "of N" nor "One page", and on one page draws no footer (the bar says its size). ──
    const wholeTotal = unfiltered && !narrowing && (complete || serverCounts !== null) ? displayTotal : null;
    const pagerTotal = wholeTotal ?? (complete ? visibleRows.length : null);
    const endKnown = !canReadOlder && pagerTotal !== null;
    const showPager = canReadOlder || (view.rows.length > 0 && (endKnown || paged.pages > 1 || paged.page > 1));

    // The header's fact (md and up): what the state row cannot say, the requests nobody has taken past their pickup
    // target, in the risk hue. Counted only over a complete read: a cut window may hold none of the oldest.
    const pastPickup = useMemo(() => rows.reduce((n, r) => n + (waitingForCrew(r) && isOverPickup(r, now) ? 1 : 0), 0), [rows, now]);
    const headline: MetaFact[] = complete
        ? [pastPickup > 0 ? { text: `${grouped(pastPickup)} past pickup`, tone: 'risk' } : { text: 'Nothing past pickup', tone: 'ok' }]
        : [];

    // The state row's counts: the rows each state would show under the search and facets set (every other filter
    // applied, as the facets count). Over a cut window a state counts to the server's figure while nothing narrows,
    // and draws no number once something does: the loaded rows cannot say how many match beyond them.
    const narrowedCounts = useMemo(() => (narrowing && complete ? countTabs(rows.filter((r) => keep(r)), now) : null), [narrowing, complete, rows, keep, now]);
    const stateCount = (key: RequestTab): number | null => {
        if (narrowing) return narrowedCounts ? narrowedCounts[key] : null;
        if (complete) return derivedCounts[key];
        return serverCounts ? serverCounts[key] : null;
    };
    const triageWaiting = (stateCount('needs_triage') ?? 0) > 0;
    // A facet's counts are over the loaded rows: over a cut window they are no count of the list, so none is drawn.
    const facetCount = (n: number): number | null => (complete ? n : null);
    const syncing = requestsSyncing;
    const canCreate = hasPermission('request:create');
    const more: HeaderAct[] = hasPermission('request:create_adhoc')
        ? [{ key: 'adhoc', label: 'Log ad-hoc', icon: 'fa-user-pen', onSelect: openAdHocModal }]
        : [];
    // A row-scoped viewer's one list: named beside the title, so the page says whose requests these are.
    const sections: ModuleSection[] = isBoardViewer
        ? []
        : [{ key: MINE_TAB, label: 'My requests', icon: 'fa-list-ul', current: true, onSelect: () => undefined }];

    const facets: BarFacet[] = isBoardViewer
        ? [
            {
                key: 'urgency',
                name: 'Urgency',
                value: urgency,
                options: URGENCY_ORDER.map((u) => ({ value: u, label: u, count: facetCount(facetCounts.byUrgency.get(u) ?? 0) })),
                anyCount: facetCount(facetCounts.urgencyAny),
                onChange: (v) => setUrgency(v === null ? null : String(v)),
            },
            {
                key: 'service',
                name: 'Service',
                value: service,
                options: serviceTypes.map((t) => ({ value: t.name, label: t.name, count: facetCount(facetCounts.byService.get(t.name) ?? 0) })),
                anyCount: facetCount(facetCounts.serviceAny),
                onChange: (v) => setService(v === null ? null : String(v)),
            },
            ...(showAssessment ? [{
                // The words a row can be marked with; Not checked only when some row reads it (the Index's quick row).
                key: 'assessment',
                name: 'Assessment',
                value: assessment,
                options: MARKED_ORDER
                    .filter((w) => w !== 'not_checked' || (facetCounts.byAssessment.get(w) ?? 0) > 0 || assessment === w)
                    .map((w) => ({ value: w, label: MARKED_LABEL[w], count: facetCount(facetCounts.byAssessment.get(w) ?? 0) })),
                anyCount: facetCount(facetCounts.assessmentAny),
                onChange: (v: string | number | null) => setAssessment(MARKED_ORDER.find((w) => w === v) ?? null),
            }] : []),
        ]
        : [];

    return (
        <div ref={rootRef} className="h-full overflow-y-auto overscroll-contain bg-ground" data-testid="requests-view">
            <ModuleHeader
                icon="fa-list-ul"
                title="Service requests"
                sectionsLabel="Service requests"
                sections={sections}
                meta={isBoardViewer && headline.length > 0 ? <span data-testid="queue-headline"><MetaFacts parts={headline} /></span> : undefined}
                more={more}
                actions={syncing || canCreate ? (
                    <>
                        {syncing && (
                            <MonoLabel as="p" size="xs" role="status" className="inline-flex items-center gap-1.5 mr-1">
                                <i className="fa-solid fa-arrows-rotate fa-spin" aria-hidden="true" />Syncing
                            </MonoLabel>
                        )}
                        {canCreate && (
                            <ActionButton size="sm" icon={<i className="fa-solid fa-plus text-[11px]" />} onClick={openCreateModal} className="max-md:min-h-11">
                                New request
                            </ActionButton>
                        )}
                    </>
                ) : undefined}
            />

            {/* Org Dashboard 1c: the queue spans the page, one scroll, the page's own. The state
                   tabs, then the bar, then the list, then its footer.  */}
            <div className="w-full px-4 sm:px-6 pt-4 pb-10 flex flex-col gap-3" data-testid="queue-body">
                {isBoardViewer && (
                    // The six states and All as the kit's page tabs, each counted only where the read can vouch for
                    // it; Needs triage's count in warn while requests wait on it.
                    <TabStrip
                        aria-label="Filter requests by state"
                        idPrefix={STATE_TABS_ID}
                        items={REQUEST_TABS.map((t) => {
                            const n = stateCount(t.key);
                            return { key: t.key, label: t.label, ...(n !== null ? { badge: n } : {}), ...(t.key === 'needs_triage' && triageWaiting ? { tone: 'warn' as const } : {}) };
                        })}
                        value={tab}
                        onChange={(key) => selectTab(key)}
                        onKeySelect={(key) => selectTab(key, true)}
                        data-testid="queue-states"
                    />
                )}
                <FilterBar
                    label="Filter requests"
                    search={{ value: searchTerm, onChange: setSearchTerm, placeholder: 'Handle, ref, place or details', label: 'Search requests' }}
                    facets={facets}
                    // Where the footer says the whole, the bar counts only while narrowed ("1 of 4"); over a cut window
                    // nothing vouches for an "of", so the bar says how many rows it shows.
                    count={complete || wholeTotal !== null
                        ? { shown: visibleRows.length, total: tabRows.length, noun: 'requests', nounOne: 'request', order: 'newest first', narrowedOnly: true }
                        : { shown: visibleRows.length, noun: 'requests', nounOne: 'request', order: 'newest first' }}
                    onClearAll={clearAll}
                />

                {paged.page > 1 && view.changed && (
                    <div role="status" className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 rounded-lg border border-accent-line bg-accent-soft px-4 py-2 animate-rise" data-testid="queue-new">
                        <span className="text-[12.5px] text-ink">{view.arrived > 0 ? 'New requests arrived.' : 'The list has changed since you opened this page.'}</span>
                        <ActionButton variant="link" size="sm" onClick={() => paged.setPage(1)} className="max-md:min-h-11">Back to page 1</ActionButton>
                    </div>
                )}

                <div
                    className="flex flex-col"
                    {...(isBoardViewer ? { id: `${STATE_TABS_ID}-panel`, role: 'tabpanel', 'aria-labelledby': `${STATE_TABS_ID}-tab-${tab}` } : {})}
                >
                    <h2 ref={headRef} tabIndex={-1} className="sr-only">
                        {paged.total > 0 ? `Requests ${grouped(paged.from)} to ${grouped(paged.to)}` : 'Requests'}
                    </h2>
                    {/* A new page rises in (keyed on the page; folded under reduced motion), so a move is seen. */}
                    <div key={paged.page} className="animate-rise" data-queue-page={paged.page}>
                        <RowTable<HydratedServiceRequest>
                            caption="Service requests"
                            density="house"
                            columns={columns}
                            rows={paged.rows}
                            rowKey={(r) => r.id}
                            selectedKey={selectedRequest?.id}
                            expandedKey={expandedKey}
                            onExpand={setExpandedKey}
                            onRowClick={(r) => setExpandedKey((k) => (k === r.id ? null : r.id))}
                            renderExpanded={renderExpanded}
                            // The open row keeps its tint while its region is showing (the canvas's rowBg).
                            rowClassName={(r) => (r.id === expandedKey ? 'bg-panel-2' : undefined)}
                            prefs={fmt.prefs}
                            emptyState={narrowing ? (
                                <span className="inline-flex flex-wrap items-center gap-x-3 gap-y-1">
                                    {provenance ? <ProvenanceEmpty {...provenance} /> : <span>Nothing matches these filters.</span>}
                                    <ActionButton variant="link" size="sm" onClick={clearNarrowing} className="max-md:min-h-11">Clear filters</ActionButton>
                                </span>
                            ) : provenance ? <ProvenanceEmpty {...provenance} /> : stateWords.empty}
                        />
                    </div>
                    {olderNote !== null && olderNote.key === listKey && (
                        <p role="status" className="mt-3 text-[12.5px] text-mute" data-testid="older-note">{olderNote.text}</p>
                    )}
                    {showPager && (
                        <Pager
                            page={paged.page}
                            pages={endKnown ? paged.pages : null}
                            hasNext={canReadOlder || (!endKnown && paged.page < paged.pages)}
                            total={pagerTotal}
                            noun="requests"
                            nounOne="request"
                            words="time"
                            onPage={onPage}
                            busy={pages.loading}
                            size={pageSize}
                            onSize={setPageSize}
                            focusRef={headRef}
                            label="Request pages" className="mt-3"
                        />
                    )}
                </div>

                {provenance && <Provenance {...provenance} prefs={fmt.prefs} />}
            </div>
        </div>
    );
};

export default ServiceRequestsView;
