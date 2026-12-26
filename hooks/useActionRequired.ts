import { createContext, use, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useData } from '../contexts/DataContext';
import { useIntel } from '../contexts/IntelContext';
import { useGovernment } from '../contexts/GovernmentContext';
import { useWatchSubset } from '../contexts/useWatchSubset';
import { useAuth } from '../contexts/AuthContext';
import { useNavigation } from '../contexts/NavigationContext';
import { usePersistentNotifications } from '../contexts/PersistentNotificationsContext';
import { useOpenNotificationLink } from './useOpenNotificationLink';
import { currentNoticeLink } from '../lib/ledger';
import apiService from '../services/apiService';
import { electionTarget, orderTarget } from '../components/views/government/shell/govTargets';
import { isGovBlock } from '../components/views/government/shell/useGovRead';
import { NEW_ORDER_FALLBACK_MS, type GovOwedVote } from '../lib/governmentReads';
import { bulletinSeverityOf } from '../lib/intelVocab';
import { peopleOpsPlaceOfHrTab } from '../lib/moduleNav';
import { moduleOn } from '../lib/modules';
import { isClientTier } from '../lib/clientTier';
import { readNeedsYou, type NeedsYouRead } from '../components/views/peopleOps/needsYouRead';
import { PEOPLE_OPS_VIEW, peekBootAddress } from '../lib/addressable';
import { PEOPLE_NEEDS_SHARED_MS, type AskPeopleNeeds, type PeopleNeedsShare } from './usePeopleNeeds';
import { needsYouModel, owedRowLink } from '../components/views/peopleOps/needsYou/needsYouModel';
import type { NeedsState } from '../components/views/home/needsState';
import { useNow } from './useNow';
import {
    groupHappened,
    isNotificationVoice,
    isOpenAction,
    SYSTEM_RESOLUTION_WORDS,
    discordJoinHrefOf,
    type NotificationCategory,
    type NotificationVoice,
} from '../lib/notificationSpine';
import {
    ElectionStatus,
    GovernmentElection,
    PersistentNotification,
    ServiceRequestStatus,
    UrgencyLevel,
} from '../types';

const CRITICAL_BULLETIN_WINDOW_MS = 24 * 60 * 60 * 1000;  // 24h
// Refetch-on-refocus throttle. The badge wants reasonably fresh marketplace/gov
// counts when the user returns to the tab, but firing an RPC on EVERY
// visibilitychange (which fires on every tab switch) was wasteful — two RPCs per
// refocus for the whole session. Cap focus-driven refetches to once per interval;
// the initial on-mount fetch is unchanged (the bell badge is always on screen).
const FOCUS_REFETCH_MS = 2 * 60 * 1000;  // 2 min

/**
 * One item shape the bell and the needs-you rail both render. Spine rows (the durable inbox)
 * and the computed sources below fold into it; OwedRow renders it without knowing which it
 * came from.
 */
export interface OwedItem {
    key: string;                                  // 'n-<notificationId>' | 'c-<computed id>'
    kind: 'action' | 'resolved' | 'fyi';
    title: string; detail?: string; at: string;   // ISO
    /** action: recipients - 1 (spine); undefined (computed = yours); null: the spine row's holders were not counted. */
    others?: number | null;
    resolvedBy?: { name: string; after?: string };// resolved rows only — REQUIRED by OwedRow
    grouped?: number;                             // fyi groups > 1
    /** w6-needs: a fold's rows still unread (the head's included), so a kind counts notices, never fold heads. */
    groupedUnread?: number;
    /**
     * A fold's other rows, newest first, each opening its own record and marking only itself read. Present only on a fold
     * (`grouped` > 1); the head is the item itself.
     */
    folded?: OwedFoldRow[];
    unread: boolean;
    origin: 'spine' | 'computed';
    notificationIds: number[];                    // spine rows folded into this item
    category?: NotificationCategory;
    /** w6-needs: the module its subject lives in (a spine row's `source`, a computed row's type): the Needs-you page's kind. */
    source?: string;
    /** The spine row's notice type (`intel_report_filed`): the bell folds Intelligence's review rows by it (bellIntelFold.ts). */
    type?: string;
    /**
     * Who is speaking: `org` (an EAM), `build` (a release notice), `platform`. Carried from the spine row; OwedRow draws it
     * as the kit VoiceMark. Absent on a module's own notice and on every computed item.
     */
    voice?: NotificationVoice;
    /** A computed priority-1 item (the rail fills its CTA with the accent); undefined otherwise. */
    critical?: boolean;
    /** The detail is classified (an Intelligence bulletin's title), so the row draws it marked and the report's picture leaves it out. */
    classified?: true;
    open: () => void;                             // marks read (spine) then navigates
    remove?: () => void;                          // spine, non-action only
}

/** One row folded under a grouped notice: its own title, time and record. */
export interface OwedFoldRow {
    key: string;                                  // 'n-<notificationId>'
    title: string;
    at: string;                                   // ISO
    unread: boolean;
    open: () => void;                             // marks this row alone read, then opens its own record
}

export interface UseActionRequiredResult {
    needsYou: OwedItem[];    // spine open actions (oldest first) + computed action items
    happened: OwedItem[];    // groupHappened(spine non-action rows) newest first, resolved rows as kind 'resolved', + computed advisories as fyi
    openActionCount: number; // spine openActionCount + computed action items — the badge
    unreadCount: number;
    criticalCount: number;   // computed priority-1 items, kept for the panel's header
    /** The inbox has answered: until then no figure and no "nothing" is the member's. */
    loaded: boolean;
    /** The inbox's read failed and none has landed: the owed rows could not be told. */
    readFailed: boolean;
    /** The member's `people_needs_you` read, the one owed source the inbox does not carry: 'read' for a member who has none. */
    peopleNeedsState: NeedsState;
    /** Ask again what could not be read: the inbox, People Ops, or both. */
    readAgain: () => void;
}

type ComputedType = 'hr' | 'marketplace' | 'government' | 'request' | 'intel';
type ComputedView = 'requests' | 'marketplace' | 'government' | 'hr' | 'intel';

/** A computed source row, before it becomes an OwedItem. */
interface ComputedItem {
    type: ComputedType;
    id: string;
    title: string;
    subtitle?: string;
    /** 1 = critical, 2 = normal, 3 = informational */
    priority: 1 | 2 | 3;
    /**
     * 'action' = the member must do something; 'advisory' = a notice, nothing owed. Apply 29b's
     * test before choosing: could the member, or another holder, make this obsolete by DOING
     * something? If not it is advisory — it lands in Happened and never on the badge.
     */
    category: 'action' | 'advisory';
    /** What the notice means to the member (29f) — the same word a spine row would carry. */
    spineCategory: NotificationCategory;
    createdAt?: string;
    /** High-level view key the closure routes to */
    targetView: ComputedView;
    /** Optional specific record id the closure can deep-link to */
    targetId?: string;
    /** Optional sub-tab the closure activates within the target view */
    targetTab?: string;
}

/**
 * An order in force that applies to the member, issued this week; the home strip's "changed for me" line
 * (`gov_citizen&part=changed`, read strictly on the server), which replaced the retired `gov:list_orders` (every order,
 * to every gov:view holder). An order scoped to units reaches only their members, as its notice does.
 */
interface ExecutiveOrderRow {
    id: string;
    title: string;
    issuedAt: string;
    issuerId: number | null;
}

/**
 * The read's rows the spine has NOT told this member about (a member the spine never told, who joined the unit after the
 * publish, hears of it here), or null when it is not the answer the bell reads (a failed line, or a told-check that failed,
 * adds nothing, never a guess).
 */
export function landChangedOrders(raw: unknown): ExecutiveOrderRow[] | null {
    const answer = raw as { changedForMe?: unknown; notifiedOrders?: unknown } | null;
    const block = answer?.changedForMe;
    const told = answer?.notifiedOrders;
    if (!isGovBlock(block) || block.state !== 'ok' || !isGovBlock(told) || told.state !== 'ok') return null;
    const rows = (block.data as { rows?: unknown } | null)?.rows;
    if (!Array.isArray(rows) || !Array.isArray(told.data)) return null;
    const notified = new Set((told.data as unknown[]).filter((id): id is string => typeof id === 'string'));
    const out: ExecutiveOrderRow[] = [];
    for (const r of rows as Array<Record<string, unknown>>) {
        if (!r || typeof r.id !== 'string' || typeof r.issuedAt !== 'string' || r.status !== 'active' || notified.has(r.id)) continue;
        const issuer = r.issuer as { id?: unknown } | null | undefined;
        out.push({
            id: r.id,
            title: typeof r.title === 'string' ? r.title : '',
            issuedAt: r.issuedAt,
            issuerId: issuer && typeof issuer.id === 'number' ? issuer.id : null,
        });
    }
    return out;
}

/**
 * The elections a member still owes a ballot in. Only an election in Voting takes one: a Runoff
 * parent is decided (its runoff is its own election, which shows here once it opens). The
 * server computes `hasVoted` for the viewer, so it is trusted as given: only an explicit
 * `false` asks, and an answer the server did not give asks nothing. An election past its stored
 * close is shut before the clock records it (the ballot trigger refuses), so it drops out too.
 */
export function awaitingYourVote(elections: readonly GovernmentElection[], nowMs: number): GovernmentElection[] {
    return elections.filter((e) => {
        if (e.status !== ElectionStatus.Voting || e.hasVoted !== false) return false;
        const end = e.votingEnd ? Date.parse(e.votingEnd) : NaN;
        return !Number.isFinite(end) || end > nowMs;
    });
}

/** Oldest first for "Needs you" (29c: owed work is sorted by age). An unparseable stamp sorts last. */
const stamp = (iso: string): number => {
    const t = new Date(iso).getTime();
    return Number.isNaN(t) ? Number.POSITIVE_INFINITY : t;
};

/** The provider's feed (contexts/ActionRequiredProvider.tsx). */
export const ActionRequiredContext = createContext<UseActionRequiredResult | null>(null);

/**
 * The home strip's owed votes, handed up: `gov_citizen`'s needs me, the elections a member can vote in and has not, read
 * whole and strictly on the server. The bell's "Cast your vote" fallback reads it in place of the whole government bundle,
 * which the strip no longer asks for. A list, or null when that line could not be read (it then vouches for nothing, and the
 * bundle, where one is held, stays the fallback's answer).
 */
export type HandOwedVotes = (votes: readonly GovOwedVote[] | null) => void;
export const OwedVotesHandContext = createContext<HandOwedVotes | null>(null);
/** The provider's hand (null outside it: nothing to hand to). */
export const useHandOwedVotes = (): HandOwedVotes | null => use(OwedVotesHandContext);

/** One owed election as the bell's fallback item reads it, from either source. */
interface OwedElection { id: number; title: string; openedAt: string | null }

/**
 * The elections the fallback offers: the newer of the two answers. The strip's list, when it was handed while the bundle now
 * held was already held (a bundle landing after it is the newer answer); else the bundle's, as before. Each still open at
 * the minute's tick.
 */
export function owedElectionsOf(
    handed: { votes: readonly GovOwedVote[]; over: readonly GovernmentElection[] } | null,
    elections: readonly GovernmentElection[],
    nowMs: number,
): OwedElection[] {
    if (handed !== null && handed.over === elections) {
        return handed.votes
            .filter((v) => v.kind === 'election' && (v.closesAt === null || !Number.isFinite(Date.parse(v.closesAt)) || Date.parse(v.closesAt) > nowMs))
            .map((v) => ({ id: v.id, title: v.title, openedAt: v.openedAt ?? null }));
    }
    return awaitingYourVote(elections, nowMs)
        .map((e) => ({ id: e.id, title: e.title || e.position?.name || '', openedAt: e.nominationsClosedAt ?? e.votingStart ?? null }));
}

/** What needs the member, and what happened: the one feed the provider holds. */
export function useActionRequired(): UseActionRequiredResult {
    const feed = use(ActionRequiredContext);
    if (!feed) throw new Error('useActionRequired must be used within an ActionRequiredProvider');
    return feed;
}

/**
 * A `people_needs_you` read: `out` until it lands, `spent` once the page it was asked on (`on`) has been left. `page`: People Ops'
 * own read (with the transfers' Open mark), asked only on a boot straight onto People Ops; `taken` once People Ops drew it.
 */
interface PeopleNeedsAsked { startedAt: number; read: Promise<NeedsYouRead>; out: boolean; spent: boolean; page: boolean; taken: boolean; on: string }

/** Home, as a view key: what the shell is on while a boot address is still being followed (lib/bootAddress.ts HOME_VIEW). */
const HOME_VIEW = 'dashboard';

/**
 * The boot's address names People Ops' pages (not a case: a case page reads no Needs you). Peeked before AddressableRecords takes
 * the stash and moves the shell there (hooks/useAddressHold.ts reads it at the same moment): until it has, the shell is on Home.
 */
const bootNamesPeopleOps = (): boolean => {
    const address = peekBootAddress();
    return !address.entity && address.view === PEOPLE_OPS_VIEW;
};

/** A read of this kind (People Ops' own, or Home's), asked on this page and not left since, still out or started this recently. */
const sharable = (last: PeopleNeedsAsked | null, page: boolean): last is PeopleNeedsAsked =>
    !!last && last.page === page && !last.spent && (last.out || Date.now() - last.startedAt <= PEOPLE_NEEDS_SHARED_MS);

interface PeopleOpsWaiting { count: number; floor: boolean; overdue: number }
/** What People Ops answered (null: the read failed), and whose it is: another member's count is never drawn for the next. */
interface PeopleOpsAnswer { memberId: number | null; waiting: PeopleOpsWaiting | null }

/**
 * The centre's feed: what needs the member, and what happened. Built ONCE, by the provider; every reader takes it from there.
 *
 * Two inputs. The spine (`usePersistentNotifications`) is the durable inbox — an open action row
 * is owed work until somebody resolves it, a resolved one fades and names who acted, and fyi
 * rows fold at read time. The computed sources are the pre-spine pattern (a source row in an
 * actionable state surfaces an item and it disappears when the row changes); each keeps its own
 * lazy RPC exactly as before, and each is converted by its module session, not here.
 *
 * The badge counts ONE thing — owed work, never unread: the spine's open-action count plus the
 * computed action items.
 */
export function useActionRequiredFeed(): { feed: UseActionRequiredResult; peopleNeeds: PeopleNeedsShare; handOwedVotes: HandOwedVotes } {
    const { hydratedServiceRequests, orgMeta } = useData();
    const { activeBulletins } = useIntel();
    const { governmentElections, governmentsFeatureConfig } = useGovernment();
    const { currentUser, hasPermission } = useAuth();
    const { activeView, setActiveView, viewRequestDetails, openIntel, openGovernment, openPeopleOps } = useNavigation();
    const spine = usePersistentNotifications();
    const { notifications, unreadCount, loaded, failed, refresh, markRead, deleteNotification } = spine;
    const openLink = useOpenNotificationLink();

    const [recentOrders, setRecentOrders] = useState<ExecutiveOrderRow[]>([]);
    // The home strip's owed votes (OwedVotesHandContext), whose they are, and the bundle's elections held when they came.
    const [handed, setHanded] = useState<{ memberId: number | null; votes: readonly GovOwedVote[]; over: readonly GovernmentElection[] } | null>(null);
    const electionsRef = useRef(governmentElections);
    useEffect(() => { electionsRef.current = governmentElections; });
    // Reference "now" for the freshness windows below. Captured once for the
    // hook's lifetime (impure Date.now() cannot run during render). The windows
    // are long (24–48h) and the underlying rows are refetched on tab refocus, so
    // a mount-time reference is behaviour-equivalent for this notification feed.
    const [now] = useState(() => Date.now());
    // A vote's close is compared with a minute ticker, not the mount: "Cast your vote" goes at the close, before the Government
    // clock's next pass records it.
    const tickMs = useNow().getTime();

    // The Marketplace's owed work is the spine's own rows (an offer waiting on the member or the org's sellers,
    // `marketplace_offer`; a delivery to confirm, `marketplace_confirm`), each resolved where its work is done. The v15 computed
    // "Contract awaiting your response" item counted the same offer a second time and is gone: the badge counts the owed rows.
    const governmentEnabled = governmentsFeatureConfig?.enabled === true;
    const canSeeGovernment = hasPermission('gov:view');
    // The "Cast your vote" fallback below shows the government bundle, so it holds a watch on it for a member who may vote
    // (a signal re-reads it once a screen has loaded it, as before).
    useWatchSubset('government', governmentEnabled && canSeeGovernment && hasPermission('gov:participate'));
    const uid = currentUser?.id ?? null;
    const isClient = isClientTier(currentUser, orgMeta);
    const handOwedVotes = useCallback<HandOwedVotes>((votes) => {
        setHanded(votes === null ? null : { memberId: uid, votes, over: electionsRef.current });
    }, [uid]);
    // Another member's list is never this one's.
    const handedHere = handed !== null && handed.memberId === uid ? handed : null;

    // Lazy-fetch the orders that changed for the member, also not in DataContext (it replaced the retired
    // gov:list_orders).
    const ordersLoadedAtRef = useRef(0);
    const readsOrders = governmentEnabled && canSeeGovernment && uid !== null && !isClient;
    useEffect(() => {
        if (!readsOrders) return;
        let cancelled = false;
        const load = () => {
            ordersLoadedAtRef.current = Date.now();
            // A read that fails or is refused clears the line: the last answer's orders are not vouched for any more (one
            // may have been revoked since), and a line the bell cannot vouch for adds nothing.
            apiService.getStateSubset('gov_citizen&part=changed').then((raw: unknown) => {
                if (!cancelled) setRecentOrders(landChangedOrders(raw) ?? []);
            }).catch(() => { if (!cancelled) setRecentOrders([]); });
        };
        load();
        const onVisible = () => {
            if (document.visibilityState === 'visible' && Date.now() - ordersLoadedAtRef.current > FOCUS_REFETCH_MS) load();
        };
        document.addEventListener('visibilitychange', onVisible);
        return () => { cancelled = true; document.removeEventListener('visibilitychange', onVisible); };
    }, [readsOrders, uid]);

    // What waits on the member in People Ops that the spine does not carry (the one computed People Ops item). Read lazily
    // from `people_needs_you` while People Ops is on, for a member (never a Client) who may open it; a read that fails
    // clears the item rather than keep a count it cannot vouch for, and the feed says it failed or is still out: with no
    // answer held, "nothing waits" is not yet anybody's to say. Home asks it at every opening, its People Ops widget shares
    // that read (hooks/usePeopleNeeds.ts), and the item follows whichever read started last.
    const peopleOpsOn = moduleOn(orgMeta?.features as Record<string, { enabled?: boolean }> | undefined, 'hr');
    const peopleOpsReader = peopleOpsOn && hasPermission('hr:view') && uid !== null && !isClient;
    const [peopleOpsAnswer, setPeopleOpsAnswer] = useState<PeopleOpsAnswer | null>(null);
    const peopleNeedsRef = useRef<PeopleNeedsAsked | null>(null);
    const peopleOpsLoadedAtRef = useRef(0);
    // The owed rows the last read judged withheld from them for recusal now (judgeOwedCases): the bell opens each on Needs you.
    const recusedOwedRef = useRef<ReadonlySet<number>>(new Set());
    // The page the member is on, as the last read knows it (the layout effect below spends a read when it changes).
    const readOnViewRef = useRef(activeView);
    // The boot's own ask has not been made yet (the provider's effect is still to run): People Ops' first read, if it comes
    // first, is that ask.
    const bootAskDueRef = useRef(true);
    // Whether the boot's address names People Ops, peeked once the member is known (a layout effect: before AddressableRecords's
    // own effect takes the stash and moves the shell off Home, so the bell's boot ask, made from Home, still knows where it goes).
    const bootOntoPeopleOpsRef = useRef<boolean | null>(null);
    useLayoutEffect(() => {
        if (uid !== null && bootOntoPeopleOpsRef.current === null) bootOntoPeopleOpsRef.current = bootNamesPeopleOps();
    }, [uid]);
    const beginPeopleNeeds = useCallback((page: boolean, on: string = readOnViewRef.current): PeopleNeedsAsked => {
        // Home's read (never drawn with Open): the transfers' Open mark is not asked. People Ops' own read on a boot onto it
        // (its Open marks are what its rows draw): the bell counts it the same way, the marks are on rows it never counts.
        const asked: PeopleNeedsAsked = { startedAt: Date.now(), read: readNeedsYou(page ? 'page' : 'home'), out: true, spent: false, page, taken: false, on };
        peopleNeedsRef.current = asked;
        peopleOpsLoadedAtRef.current = asked.startedAt;
        // A failure is being read again; an answer held stands till the next one lands.
        setPeopleOpsAnswer((held) => (held?.waiting ? held : null));
        asked.read.then((read) => {
            asked.out = false;
            if (peopleNeedsRef.current !== asked) return;
            recusedOwedRef.current = new Set(read.owed.rows.filter((r) => r.recused !== undefined).map((r) => r.id));
            const m = needsYouModel({ ...read, owed: { rows: [], meta: null, more: false } }, Date.now(), false);
            const unclaimed = m.unclaimed?.length ?? 0;
            setPeopleOpsAnswer({ memberId: uid, waiting: { count: m.waiting + unclaimed, floor: m.yoursFloor || m.unclaimedFloor, overdue: m.overdue } });
        }).catch(() => {
            if (peopleNeedsRef.current !== asked) return;
            // Nobody is handed a failed read later: the next ask reads.
            peopleNeedsRef.current = null;
            setPeopleOpsAnswer({ memberId: uid, waiting: null });
        });
        return asked;
    }, [uid]);
    const askPeopleNeeds = useCallback<AskPeopleNeeds>((again) => {
        const last = peopleNeedsRef.current;
        if (!again && sharable(last, false)) return last.read;
        return beginPeopleNeeds(false).read;
    }, [beginPeopleNeeds]);
    // A boot straight onto People Ops: the bell's ask and People Ops' first read are one read, whichever comes first. People
    // Ops takes it once, on its mount's first read only (PeopleOpsView); anything else it reads itself. The shell is still on
    // Home while a boot address is followed: a boot whose address names People Ops asks People Ops' read there, for People Ops
    // (`on`), and the shell's arrival on People Ops does not spend it.
    const askBootPeopleNeeds = useCallback((): Promise<NeedsYouRead> => {
        bootAskDueRef.current = false;
        const view = readOnViewRef.current;
        // The address is the boot's alone: a later ask (the provider's effect run again) is made where the shell is.
        const onto = view === PEOPLE_OPS_VIEW || (view === HOME_VIEW && bootOntoPeopleOpsRef.current === true);
        bootOntoPeopleOpsRef.current = false;
        if (!onto) return askPeopleNeeds(false);
        const last = peopleNeedsRef.current;
        return sharable(last, true) ? last.read : beginPeopleNeeds(true, PEOPLE_OPS_VIEW).read;
    }, [askPeopleNeeds, beginPeopleNeeds]);
    const takePeopleOpsRead = useCallback((): Promise<NeedsYouRead> | null => {
        const last = peopleNeedsRef.current;
        if (sharable(last, true) && !last.taken) {
            last.taken = true;
            return last.read;
        }
        if (!bootAskDueRef.current || readOnViewRef.current !== PEOPLE_OPS_VIEW) return null;
        const asked = beginPeopleNeeds(true);
        asked.taken = true;
        return asked.read;
    }, [beginPeopleNeeds]);
    const spendPeopleNeeds = useCallback(() => {
        if (peopleNeedsRef.current) peopleNeedsRef.current.spent = true;
    }, []);
    // A read is for the page it was asked on: a sign-in on another page, or a refocus there, is not the answer Home opens
    // with. A layout effect, so it runs before the opening page's own ask.
    // The one read not spent by a change of view is the boot's own People Ops read as the shell arrives on People Ops.
    useLayoutEffect(() => {
        if (readOnViewRef.current === activeView) return;
        readOnViewRef.current = activeView;
        if (peopleNeedsRef.current?.on !== activeView) spendPeopleNeeds();
    }, [activeView, spendPeopleNeeds]);
    useEffect(() => {
        if (!peopleOpsReader) return;
        void askBootPeopleNeeds().catch(() => undefined);
        const onVisible = () => {
            if (document.visibilityState === 'visible' && Date.now() - peopleOpsLoadedAtRef.current > FOCUS_REFETCH_MS) void askPeopleNeeds(true).catch(() => undefined);
        };
        document.addEventListener('visibilitychange', onVisible);
        // Another member, or one who may no longer read it: the answer held is nobody's.
        return () => {
            peopleNeedsRef.current = null;
            recusedOwedRef.current = new Set();
            bootAskDueRef.current = true;
            document.removeEventListener('visibilitychange', onVisible);
        };
    }, [peopleOpsReader, askPeopleNeeds, askBootPeopleNeeds]);
    const peopleNeeds = useMemo<PeopleNeedsShare>(
        () => ({ reader: peopleOpsReader, ask: askPeopleNeeds, spend: spendPeopleNeeds, takePeopleOps: takePeopleOpsRead }),
        [peopleOpsReader, askPeopleNeeds, spendPeopleNeeds, takePeopleOpsRead],
    );
    const peopleOpsHeld = peopleOpsReader && peopleOpsAnswer?.memberId === uid ? peopleOpsAnswer : null;
    const peopleOpsShown = peopleOpsHeld?.waiting ?? null;
    const peopleNeedsState: NeedsState = !peopleOpsReader || peopleOpsShown ? 'read' : peopleOpsHeld ? 'failed' : 'reading';

    // An election's open vote is owed work on the spine (an action row per voter, source `government`, subject
    // `election:<id>`). The computed "Cast your vote" stays only as the FALLBACK where no open vote row has the same
    // subject: an election opened before the deploy, or an audience past the spine's cap. Only a VOTE row stands in
    // for it (an officer's open flag or certify row on the same election is other work).
    const openGovernmentSubjects = useMemo(() => new Set(notifications
        .filter((n) => isOpenAction(n) && n.source === 'government' && n.type === 'election_voting_open' && typeof n.sourceId === 'string')
        .map((n) => n.sourceId as string)), [notifications]);

    const computed = useMemo<ComputedItem[]>(() => {
        if (!currentUser) return [];
        const out: ComputedItem[] = [];
        const uid = currentUser.id;

        // --- People Ops: ONE computed item, from the Needs you read (every band the member's own). Its owed rows are spine
        // rows already on the badge, so the item counts only what the spine does not carry: the member's interviews, the
        // cases they hold, and the unclaimed cases a caseworker may claim. A read that failed adds nothing.
        if (peopleOpsShown && peopleOpsShown.count > 0) {
            const { count, floor, overdue } = peopleOpsShown;
            out.push({
                type: 'hr',
                id: 'people-ops',
                title: `${count.toLocaleString('en-GB')}${floor ? '+' : ''} waiting on you in People Ops`,
                subtitle: overdue > 0 ? `${overdue.toLocaleString('en-GB')} overdue` : 'Cases and interviews that need you',
                priority: overdue > 0 ? 1 : 2,
                category: 'action',
                spineCategory: 'work',
                targetView: 'hr',
                targetTab: 'overview',
            });
        }

        // Diplomacy: v15's org-wide unread count is retired with its bundle. A message waiting on us is the spine's owed
        // `alliance_message` row (counted above), owed only to members who can open it (owed work, never unread), and the
        // Inbox's Waiting on us.

        // --- Service requests assigned to me as responder ---
        const assignedActive = hydratedServiceRequests.filter((r) =>
            Array.isArray(r.assignedMemberIds) && r.assignedMemberIds.includes(uid) &&
            [ServiceRequestStatus.Accepted, ServiceRequestStatus.InProgress].includes(r.status),
        );
        for (const r of assignedActive) {
            out.push({
                type: 'request',
                id: `req-${r.id}`,
                title: `${r.serviceType} · ${r.status}`,
                subtitle: r.location || 'Unassigned location',
                priority: r.urgency === UrgencyLevel.Critical ? 1 : 2,
                category: 'action',
                spineCategory: 'ops_duty',
                createdAt: r.createdAt,
                targetView: 'requests',
                targetId: r.id,
            });
        }

        // --- One ask, dismissible, gone for good on that request. The dismissal is
        // the server's `ratingDismissedAt` flag, so a "Skip" on one device
        // silences the bell on every other one too.
        const pendingRating = hydratedServiceRequests.filter((r) =>
            r.clientId === uid && r.status === ServiceRequestStatus.Success && r.rated === false && !r.ratingDismissedAt,
        );
        for (const r of pendingRating) {
            out.push({
                type: 'request',
                id: `rate-${r.id}`,
                title: 'Rate completed request',
                subtitle: `${r.serviceType} · ${r.location || ''}`,
                priority: 2,
                category: 'action',
                spineCategory: 'about_me',
                createdAt: r.updatedAt,
                targetView: 'requests',
                targetId: r.id,
            });
        }

        // --- Government: elections open for your vote ---
        if (governmentEnabled && canSeeGovernment && hasPermission('gov:participate') && Array.isArray(governmentElections)) {
            for (const e of owedElectionsOf(handedHere, governmentElections, tickMs)) {
                if (openGovernmentSubjects.has(`election:${e.id}`)) continue;
                out.push({
                    type: 'government',
                    id: `election-${e.id}`,
                    title: 'Cast your vote',
                    subtitle: e.title || 'Open election',
                    priority: 2,
                    category: 'action',
                    spineCategory: 'org_business',
                    createdAt: e.openedAt ?? undefined,
                    targetView: 'government',
                    targetId: `election:${e.id}`,
                });
            }
        }

        // --- Government: recent orders (<48h old, in force, that apply to the member) ---
        // Never the member's own order (the spine never tells an actor of their own act), nor one the spine already told
        // (the server's `notifiedOrders`, dropped as the read lands).
        if (governmentEnabled && canSeeGovernment && recentOrders.length > 0) {
            const freshOrders = recentOrders.filter((o) => {
                if (o.issuerId === uid) return false;
                const issued = new Date(o.issuedAt).getTime();
                return Number.isFinite(issued) && now - issued < NEW_ORDER_FALLBACK_MS;
            });
            for (const o of freshOrders) {
                out.push({
                    type: 'government',
                    id: `order-${o.id}`,
                    title: 'A new order applies to you',
                    subtitle: o.title || 'Open it to read it.',
                    priority: 3,
                    // Advisory, not owed work: an order is read, never acknowledged — no action
                    // exists that clears it (29b's test), so it never counts on the badge.
                    category: 'advisory',
                    spineCategory: 'org_business',
                    createdAt: o.issuedAt,
                    targetView: 'government',
                    targetId: `order:${o.id}`,
                });
            }
        }

        // --- A bulletin is hostile / caution / watch; a v15 row's High and Critical read hostile (lib/intelVocab.ts
        // bulletinSeverityOf, the one mapping).
        if (hasPermission('intel:view') && Array.isArray(activeBulletins)) {
            const critical = activeBulletins.filter((b) => {
                if (bulletinSeverityOf(b.threatLevel) !== 'hostile') return false;
                const createdAt = b.createdAt;
                if (!createdAt) return false;
                return now - new Date(createdAt).getTime() < CRITICAL_BULLETIN_WINDOW_MS;
            });
            for (const b of critical) {
                out.push({
                    type: 'intel',
                    id: `bulletin-${b.id}`,
                    title: 'Hostile bulletin',
                    subtitle: b.title || 'New bulletin',
                    priority: 1,
                    category: 'advisory',
                    spineCategory: 'org_business',
                    createdAt: b.createdAt,
                    targetView: 'intel',
                    targetId: String(b.id),
                });
            }
        }

        // Sort: priority ascending (1 = critical first), then newest first
        out.sort((a, b) => {
            if (a.priority !== b.priority) return a.priority - b.priority;
            const at = a.createdAt || '';
            const bt = b.createdAt || '';
            return bt.localeCompare(at);
        });

        return out;
    }, [currentUser, hasPermission, peopleOpsShown, hydratedServiceRequests, governmentEnabled, canSeeGovernment, governmentElections, handedHere, openGovernmentSubjects, recentOrders, activeBulletins, now, tickMs]);

    // A computed item's own navigation: a bulletin opens Intelligence's Bulletins page (its live list; the shell checks the
    // viewer may open it), a request opens its detail when the row is loaded, an HR or Alliances item opens its v15 tab's new
    // page, else the view.
    const openComputed = useCallback((item: ComputedItem) => {
        if (item.type === 'intel') {
            openIntel('bulletins');
            return;
        }
        if (item.type === 'request' && item.targetId) {
            const req = hydratedServiceRequests.find((r) => r.id === item.targetId);
            if (req) {
                viewRequestDetails(req);
                return;
            }
        }
        // A Government item opens its record (an election's booth, an order), never the bare view.
        if (item.type === 'government' && item.targetId) {
            const [kind, id] = item.targetId.split(':');
            const target = kind === 'order' && id ? orderTarget(id) : kind === 'election' && Number(id) > 0 ? electionTarget(Number(id)) : null;
            if (target) {
                openGovernment(target.page, target.record);
                return;
            }
        }
        // An HR item opens its People Ops page and tab (its v15 tab's new place, HR_TAB_PLACE); none, the landing.
        if (item.targetView === 'hr') {
            const to = peopleOpsPlaceOfHrTab(item.targetTab);
            openPeopleOps(to?.page ?? null, to ? { tab: to.tab } : {});
            return;
        }
        setActiveView(item.targetView);
    }, [hydratedServiceRequests, openGovernment, openIntel, openPeopleOps, setActiveView, viewRequestDetails]);

    // Removing a folded row removes every notice in it — each is the member's own copy.
    // Sequential so the context's optimistic remove + refetch never race each other.
    const removeRows = useCallback(async (ids: number[]) => {
        for (const id of ids) {
            try {
                await deleteNotification(id);
            } catch {
                // The context restores the row and says why; the rest of the fold is left as it is.
                return;
            }
        }
    }, [deleteNotification]);

    /**
     * A spine row's own way to its record. An invite onto a Discord net opens its channel in Discord (the dock draws no Discord
     * invite); a money notice stored before money left the record opens My money (lib/ledger.ts).
     */
    const openRow = useCallback((row: PersistentNotification) => {
        const discordJoin = discordJoinHrefOf(row.metadata);
        if (discordJoin !== null) {
            window.open(discordJoin, '_blank', 'noopener,noreferrer');
            return;
        }
        // A sponsor's ask and a lead's transfer stage open their case (the view it answers them), never People Ops' own page; a
        // row owed to a holder who must override a recusal first opens Needs you, where the Override is, as does a row nobody can
        // act on yet or one Home's read judged withheld from them now, where Needs you is theirs (never a case that 404s).
        openLink(currentNoticeLink(owedRowLink(row, { needsYou: peopleOpsReader, recusedNow: recusedOwedRef.current.has(row.id) }), row.type));
    }, [openLink, peopleOpsReader]);

    /** One spine item from a row, or from a read-time fold whose head is `head`. */
    const spineItem = useCallback((head: PersistentNotification, rows: PersistentNotification[]): OwedItem => {
        const open = isOpenAction(head);
        const resolved = head.kind === 'action' && head.resolvedAt !== null;
        const ids = rows.map((r) => r.id);
        const unread = rows.some((r) => r.readAt === null);
        const recipients = head.recipients;
        const item: OwedItem = {
            key: `n-${head.id}`,
            kind: open ? 'action' : resolved ? 'resolved' : 'fyi',
            title: head.title,
            // The diffusion line — every action row says how many hold the permission.
            detail: open && recipients !== null && recipients > 1
                ? `${recipients} people can do this · nobody has yet`
                : head.body || undefined,
            at: head.createdAt,
            unread,
            origin: 'spine',
            notificationIds: ids,
            category: head.category,
            ...(head.source ? { source: head.source } : {}),
            ...(head.type ? { type: head.type } : {}),
            open: () => {
                // A fold's head marks only itself read; the rows under it are read when each is opened.
                const own = rows.length > 1 ? (head.readAt === null ? [head.id] : []) : unread ? ids : [];
                if (own.length > 0) void markRead(own);
                openRow(head);
            },
        };
        if (open) {
            item.others = recipients !== null && recipients >= 1 ? recipients - 1 : null;
        } else {
            // An unresolved action is never removable; a resolved one and a notice are.
            item.remove = () => { void removeRows(ids); };
        }
        if (resolved) {
            const by = head.resolvedBy;
            item.resolvedBy = by === null
                ? { name: 'Somebody' }
                : by.by === 'user'
                    ? { name: by.name }
                    : { name: 'This', after: SYSTEM_RESOLUTION_WORDS[by.reason] ?? by.reason };
        }
        if (!open && !resolved && rows.length > 1) {
            item.grouped = rows.length;
            item.groupedUnread = rows.filter((r) => r.readAt === null).length;
            item.folded = rows.filter((r) => r.id !== head.id).map((r): OwedFoldRow => ({
                key: `n-${r.id}`,
                title: r.title,
                at: r.createdAt,
                unread: r.readAt === null,
                open: () => {
                    if (r.readAt === null) void markRead([r.id]);
                    openRow(r);
                },
            }));
        }
        // Who is speaking, as the spine row says: a fold shares its source and category, so its head speaks for
        // it. A value the spine never writes is not carried (the row then wears no mark).
        if (isNotificationVoice(head.voice)) item.voice = head.voice;
        return item;
    }, [markRead, openRow, removeRows]);

    const computedItem = useCallback((c: ComputedItem): OwedItem => ({
        key: `c-${c.id}`,
        kind: c.category === 'action' ? 'action' : 'fyi',
        title: c.title,
        detail: c.subtitle,
        at: c.createdAt ?? '',
        unread: false,
        origin: 'computed',
        notificationIds: [],
        category: c.spineCategory,
        source: c.type,
        critical: c.priority === 1 ? true : undefined,
        ...(c.type === 'intel' ? { classified: true as const } : {}),
        open: () => openComputed(c),
    }), [openComputed]);

    const needsYou = useMemo<OwedItem[]>(() => {
        const openActions = notifications
            .filter((n) => isOpenAction(n))
            .sort((a, b) => stamp(a.createdAt) - stamp(b.createdAt))
            .map((n) => spineItem(n, [n]));
        const actions = computed.filter((c) => c.category === 'action').map(computedItem);
        return [...openActions, ...actions];
    }, [notifications, computed, spineItem, computedItem]);

    const happened = useMemo<OwedItem[]>(() => {
        const rest = notifications.filter((n) => !isOpenAction(n));
        const folded = groupHappened(rest).map((g) => spineItem(g.head, g.rows));
        const advisories = computed.filter((c) => c.category === 'advisory').map(computedItem);
        return [...folded, ...advisories];
    }, [notifications, computed, spineItem, computedItem]);

    const computedActionCount = useMemo(() => computed.filter((c) => c.category === 'action').length, [computed]);
    const criticalCount = useMemo(() => computed.filter((c) => c.priority === 1).length, [computed]);
    // The server's count covers rows beyond the inbox page; the page is the fallback until the
    // subset answers with one.
    const spineOpenCount = spine.openActionCount ?? notifications.filter((n) => isOpenAction(n)).length;

    const openActionCount = spineOpenCount + computedActionCount;
    const readFailed = failed === true && !loaded;
    const readAgain = useCallback(() => {
        if (readFailed) void refresh();
        if (peopleNeedsState === 'failed') void askPeopleNeeds(true).catch(() => undefined);
    }, [readFailed, refresh, peopleNeedsState, askPeopleNeeds]);
    const feed = useMemo<UseActionRequiredResult>(
        () => ({ needsYou, happened, openActionCount, unreadCount, criticalCount, loaded, readFailed, peopleNeedsState, readAgain }),
        [needsYou, happened, openActionCount, unreadCount, criticalCount, loaded, readFailed, peopleNeedsState, readAgain],
    );
    return { feed, peopleNeeds, handOwedVotes };
}
