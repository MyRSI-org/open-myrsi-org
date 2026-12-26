import React, { useEffect, useRef, useState } from 'react';
import { useNavigation } from '../../contexts/NavigationContext';
import { useNotification } from '../../contexts/NotificationContext';
import { useAuth } from '../../contexts/AuthContext';
import { useDataField } from '../../contexts/useDataField';
import { useGovernment } from '../../contexts/GovernmentContext';
import { useOpenEam } from '../../contexts/EamContext';
import apiService from '../../services/apiService';
import type { ReadEntityNow } from '../../types';
import { isClientTier } from '../../lib/clientTier';
import { ADDRESS_HOLD_MS } from '../../lib/bootAddress';
import { preloadView } from '../../lib/screenPreload';
import { dropHandedRead, dropHandedRequest, readOperationForAddress, readRequestForAddress, type AddressAsker } from '../views/operations/addressRead';
import { ENTITY_VIEWS, PEOPLE_OPS_VIEW, formatAddress, hasAddress, heldHrCaseView, isConsoleRecordItem, isPeopleOpsMyUnit, memberAddressTarget, meTabOfRecord, meTabOpening, parseAddress, sameFleetQuery, sameGovernmentRecord, takePendingStash, holdChangelogAnchor, type Address, type RecordTab } from '../../lib/addressable';
import { ACADEMY_VIEW, sameAcademyRecord } from '../../lib/addressable';
import { MARKETPLACE_VIEW, sameMarketplaceRecord } from '../../lib/addressable';
import { WEEK_VIEW } from '../../lib/addressable';
import { OPERATION_SETTLE_VIEW } from '../../lib/addressable';
import { ALLIANCES_VIEW, sameAllianceRecord } from '../../lib/addressable';
import { canOpenView, type ViewGateContext } from '../../lib/viewGates';
import { heldOnMarketplace } from '../../lib/marketplaceLiveWork';
import { RADIO_LINK } from '../../lib/commsVoice';
import { canOpenGovernmentAddress, canOpenPeopleOpsAddress, consoleAddressPage } from '../../lib/navManifest';
import { afterViewChange } from '../../lib/motion';
import { pageChangesAsked, pageChangesLanded } from '../../lib/pageChangeCount';
import { requestHomeArrange } from '../../lib/homeArrange';
import { heldViewTarget } from '../views/home/heldRowModel';
import { showHeldCard } from './heldCardStore';
import { landHelp } from '../../lib/help/landing';
import { REQUEST_BOARD_PERMS } from '../../lib/db/requestScope';
import { replayReturn } from '../../lib/requestsReturn';
import { beginHistoryReplay, endHistoryReplay } from '../../lib/historyReplay';

/**
 * The tenant app's address bar (Back and Forward from the shell session — see
 * lib/addressable.ts for the scheme).
 *
 * Renders nothing. Mounted ONLY inside the authenticated tree, which is what makes the
 * three things it does safe:
 *
 *  1. READ ONCE, after auth. On mount it parses the address (or the stash a login round
 *     trip left behind) and applies it: a bare `?view=` switches the view — if the
 *     viewer may open it (lib/viewGates.ts: the Sidebar's own conditions, so a link
 *     reaches nothing the sidebar would not show); an entity param resolves through
 *     that kind's permission-gated `*_detail` fetcher, and only a row the server was
 *     willing to return opens. The server answers null for "not in your org", "not
 *     yours to see" and "no longer exists" alike (read parity), so the one honest thing
 *     to say is that the record could not be opened — and to land on the list, where
 *     the viewer's own scope is what they see.
 *
 *  2. WRITE ON NAVIGATION. Once the boot read has settled, every change of view (and of
 *     the open request) is mirrored to the address. The boot PAINT — the first write,
 *     which turns whatever the link said into its canonical form — is `replaceState`,
 *     so the entry the viewer arrived on is corrected, never duplicated. Every later
 *     change to a DIFFERENT address is `pushState`: one history entry per screen, so
 *     Back returns to the previous screen and Forward to the next. An address equal to
 *     the one in the bar is never written at all.
 *
 *     A `member` needs no pre-fetch: the record view reads `personnel_record` itself and says
 *     "This member isn't on the roster." for the server's one 404. The member's own id opens
 *     their own surface (`me`, open to every member); anyone else's opens `member-record`
 *     behind that view's gate — the chip's gate — and the server's.
 *
 *     A record carries its tab: your own as `?view=me&tab=service` (Overview, `record`, is the
 *     bare `?view=me`), another member's as `&member=<id>&tab=awards`, the console's record page
 *     as `&page=people.members&item=<id>&tab=service`. The tab is applied at boot and on Back
 *     like the view, and a tab change is a navigation like any other (one entry per tab moved
 *     to).
 *
 *     An `eam` (every EAM bell row and push url) resolves through useOpenEam
 *     (contexts/EamContext.tsx): a live message the member has not acknowledged is the
 *     takeover (already up); a holder of `admin:broadcast:eam` lands on OPERATE › Broadcasts
 *     on that message, which is the one EAM screen the address bar writes
 *     (`?view=broadcasts&eam=<id>`); anyone else gets the message card over the screen they
 *     are on, and the server's one 404 reads "That message is no longer available." A Client
 *     is refused before anything is read.
 *
 *     `?view=radio` (a voice notice's push url — lib/commsVoice.ts RADIO_LINK) is not a view: the dock
 *     opens over the screen the member is on, and the address is written back to that screen.
 *
 *     An `operation` is read ONCE, by the record's own gated read (`operation:get_details`), and handed to
 *     the record (components/views/operations/addressRead.ts). What it refuses is the answer, but for the
 *     few refusals the permission-gated `operation_detail` subset (apiService.getOperation) could answer
 *     otherwise (an invitation, saving paused), and that row then decides. Either answers the seven-key
 *     stub for a PIN operation off the viewer's roster (the screen asks for the code). A Settle address
 *     reads the row alone. The tab rides with it: the address names the tab on screen once one was named or
 *     chosen (null = the tab the status opens), and a tab change is a navigation (a stored `&phase=` link
 *     is redirected by the parser, lib/addressable.ts opTabFromLegacyPhase).
 *
 *     The admin console carries its page and the one thing on it
 *     (`?view=admin&page=structure.units&item=12`; Home is the bare `?view=admin`). A page is
 *     applied at boot and on Back only through the console's own gate (lib/navManifest.ts
 *     canOpenConsolePage — the page registry's rule): a page the viewer cannot open is refused with
 *     the same notice as a view, and the console opens on Home instead of claiming a page it is not
 *     showing. When the console itself draws something other than its address names (a page
 *     withdrawn mid-session, an item the page does not draw, the refusal), it corrects the address
 *     through `replaceConsole`: that write REPLACES the entry, so the bar follows what is drawn and
 *     Back never returns to it.
 *
 *  3. BACK AND FORWARD. A `popstate` carries the browser to an entry this component
 *     minted; the address in it is applied through the SAME gated path the boot read
 *     uses — a view through `canOpenView`, a record through its gated by-id fetcher —
 *     and a view the viewer may not open (a permission withdrawn since the entry was
 *     minted) is refused with a notice, nothing navigates, and that entry's address is
 *     written back to the screen that is showing: the URL never claims a view the app
 *     is not on. While an entry is being applied, the sync write it provokes is a
 *     `replaceState` (`applyingRef`), so applying history never mints history.
 *
 * HOME WAITS. While the boot address names a record or a page, DashboardApp keeps Home unmounted (hooks/useAddressHold.ts) until
 * this component says the address has settled, `ADDRESS_HOLD_MS` at most: no read of Home's is sent for a page nobody asked for.
 * An operation's and a request's read, and their screens' code, start together here, behind the gate, as soon as the viewer is
 * known; every other record reads itself when it opens.
 *
 * Why a component and not a hook in DashboardApp: mounting under the authed branch is a
 * structural guarantee that the login page and the OAuth callback (`?code=&state=`)
 * are never rewritten by the sync effect, and a null-rendering component is what the
 * router-harness test can wrap with real providers.
 *
 * Effect discipline (all of it matters under StrictMode's mount → cleanup → mount):
 *  - the address is captured into a ref the FIRST time the boot effect runs and reused
 *    by any re-run, because by then the URL may already have been rewritten and the
 *    stash is already consumed;
 *  - `bootDone` is state, never set synchronously inside the effect: the sync paths
 *    settle in a microtask and the fetch path after its await, so the view change and
 *    the "booted" flag land in ONE render and the sync effect never writes a stale view
 *    (under the page transition the view lands a frame later, so the flag waits for it:
 *    lib/motion.ts afterViewChange; tests/pageTransitionHistory.test.tsx);
 *  - a re-run's cleanup cancels the previous run's continuation, and the re-run settles
 *    the same captured address again — nothing is lost, nothing applies twice;
 *  - the popstate listener is registered once the boot read has settled and reads the
 *    live view, the gate and the setters through refs, so it is registered once and can
 *    never hold a stale closure; each event supersedes the last one's continuation.
 */

type AddToast = ReturnType<typeof useNotification>['addToast'];

/** The one notice shape for an address that could not be followed. */
const notice = (addToast: AddToast, title: string, description: string) => addToast(
    title,
    <i className="fa-solid fa-link-slash"></i>,
    // The legacy palette argument; the kit host never paints it (variant carries the tone).
    '',
    { variant: 'warning', description },
);

const REQUEST_NOTICE = 'That request could not be opened';
const OPERATION_NOTICE = 'That operation could not be opened';
const VIEW_NOTICE = 'That page could not be opened';

const currentAddress = () => window.location.pathname + window.location.search;

/**
 * Service requests draws its state tabs only to a viewer who holds a board permission (the list's own test) and never
 * to a Client (whose page is the client's own requests): the address names a state tab only then.
 */
const holdsRequestTabs = (isClient: boolean, hasPermission: (perm: string) => boolean): boolean =>
    !isClient && REQUEST_BOARD_PERMS.some((p) => hasPermission(p));
/** The state tab an address names, for this viewer (none: Open, or the viewer's own list). */
const requestsTabFor = (address: Address, gate: ViewGateContext | null): Address['requestsTab'] | null =>
    gate !== null && holdsRequestTabs(gate.isClient, gate.hasPermission) ? address.requestsTab ?? null : null;

/** An operation's one read and its screen's code, started together (boot and Back alike), behind the gate. */
const readOperation = (id: string, settle: boolean, asker: AddressAsker): Promise<unknown> => {
    preloadView(settle ? OPERATION_SETTLE_VIEW : ENTITY_VIEWS.operation);
    return settle ? apiService.getOperation(id) : readOperationForAddress(id, asker);
};

const readRequest = (readEntityNow: ReadEntityNow, id: string): Promise<unknown> => {
    preloadView(ENTITY_VIEWS.request);
    return readRequestForAddress(readEntityNow, id);
};

interface AddressableRecordsProps {
    /** The boot address has been followed (or its limit is up): Home may be drawn. */
    onSettled?: () => void;
    /** The member asked for Home while the address was still being followed: where they are is where they stay. */
    declined?: React.RefObject<boolean>;
}

const AddressableRecords: React.FC<AddressableRecordsProps> = ({ onSettled, declined }) => {
    const {
        activeView, setActiveView, selectedRequest, viewRequestDetails, viewingMemberId, viewMemberProfile, openMe, meTab, viewingEamId, recordTab, setRecordTab,
        selectedOperation, viewOperationDetails, openSettle, operationTab, setOperationTab, setIsRadioOpen, consolePage, consoleItem, openConsole,
        replaceConsole, consoleReplaceSeq,
        financePage, financeEntry, financeWho, financeSearch, financeStatement, openFinances,
        fleetPage, fleetHull, fleetQuery, openFleet, fleetDiagram, openFleetDiagram,
        govPage, govRecord, govForm, openGovernment, replaceGovernment,
        intelPage, intelSubject, intelSubjectTab, intelHas, intelPlace, intelBulletinsTab, intelLanding, openIntel, replaceIntel,
        peopleOpsPage, peopleOpsTab, peopleOpsCase, openPeopleOps, replacePeopleOps, selectedHRApplicant,
        academyPage, academyRecord, openAcademy, replaceAcademy,
        marketplacePage, marketplaceRecord, openMarketplace, replaceMarketplace,
        alliancePage, allianceRecord, openAlliances, replaceAlliances,
        wikiTab, wikiPageId, wikiHeading, openWiki,
        qmPlace, qmHolder, openQuartermaster, storeItem, openStoreItem,
        rosterTab, rosterWeek, openRoster,
        selectedUnitDetailId, viewUnitDetail, unitTab, switchUnitTab,
        opsTab, openOperations, selectedEventId, viewEvent,
        broadcastsTab, openBroadcasts,
        weekScope, weekOffset, weekDay, openWeek,
        dispatchTab, openDispatch, requestsTab, openRequests,
    } = useNavigation();
    const { addToast } = useNotification();
    const { currentUser, hasPermission } = useAuth();
    const orgMeta = useDataField('orgMeta');
    const readEntityNow = useDataField('readEntityNow');
    const { governmentsFeatureConfig } = useGovernment();
    const openEam = useOpenEam();

    const bootRef = useRef<Address | null>(null);
    // The by-id fetch, started once; a StrictMode re-run adopts it rather than asking
    // the server twice for the same row.
    const inflightRef = useRef<Promise<unknown> | null>(null);
    const mountedRef = useRef(true);
    useEffect(() => {
        mountedRef.current = true;
        return () => { mountedRef.current = false; };
    }, []);
    const [bootDone, setBootDone] = useState(false);
    // What the viewer is looking at right now, and the gate context, both readable from
    // an async continuation. Mirrored in effects (never during render), declared ahead
    // of the boot effect so they are current by the time it runs.
    const activeViewRef = useRef(activeView);
    // Every change of view since the mount, counted: a member who goes to Operations and back to Home has still moved on.
    const viewMovesRef = useRef(0);
    useEffect(() => {
        if (activeViewRef.current !== activeView) viewMovesRef.current += 1;
        activeViewRef.current = activeView;
    }, [activeView]);
    const viewingIdRef = useRef(viewingMemberId);
    useEffect(() => { viewingIdRef.current = viewingMemberId; }, [viewingMemberId]);
    const meTabRef = useRef(meTab);
    useEffect(() => { meTabRef.current = meTab; }, [meTab]);
    const recordTabRef = useRef(recordTab);
    useEffect(() => { recordTabRef.current = recordTab; }, [recordTab]);
    const viewingEamRef = useRef(viewingEamId);
    useEffect(() => { viewingEamRef.current = viewingEamId; }, [viewingEamId]);
    const operationIdRef = useRef<string | null>(selectedOperation?.id ?? null);
    useEffect(() => { operationIdRef.current = selectedOperation?.id ?? null; }, [selectedOperation]);
    // The operation on screen, for a Back between its record and its Settle page: the same row, no read.
    const operationRef = useRef(selectedOperation);
    useEffect(() => { operationRef.current = selectedOperation; }, [selectedOperation]);
    const operationTabRef = useRef(operationTab);
    useEffect(() => { operationTabRef.current = operationTab; }, [operationTab]);
    const consolePageRef = useRef(consolePage);
    useEffect(() => { consolePageRef.current = consolePage; }, [consolePage]);
    const consoleItemRef = useRef(consoleItem);
    useEffect(() => { consoleItemRef.current = consoleItem; }, [consoleItem]);
    const openEamRef = useRef(openEam);
    useEffect(() => { openEamRef.current = openEam; }, [openEam]);
    const financePageRef = useRef(financePage);
    useEffect(() => { financePageRef.current = financePage; }, [financePage]);
    const financeEntryRef = useRef(financeEntry);
    useEffect(() => { financeEntryRef.current = financeEntry; }, [financeEntry]);
    const financeWhoRef = useRef(financeWho);
    useEffect(() => { financeWhoRef.current = financeWho; }, [financeWho]);
    const financeSearchRef = useRef(financeSearch);
    useEffect(() => { financeSearchRef.current = financeSearch; }, [financeSearch]);
    const financeStatementRef = useRef(financeStatement);
    useEffect(() => { financeStatementRef.current = financeStatement; }, [financeStatement]);
    const openFinancesRef = useRef(openFinances);
    useEffect(() => { openFinancesRef.current = openFinances; }, [openFinances]);
    const fleetPageRef = useRef(fleetPage);
    useEffect(() => { fleetPageRef.current = fleetPage; }, [fleetPage]);
    const fleetHullRef = useRef(fleetHull);
    useEffect(() => { fleetHullRef.current = fleetHull; }, [fleetHull]);
    const fleetQueryRef = useRef(fleetQuery);
    useEffect(() => { fleetQueryRef.current = fleetQuery; }, [fleetQuery]);
    const openFleetRef = useRef(openFleet);
    useEffect(() => { openFleetRef.current = openFleet; }, [openFleet]);
    // A diagram's record.
    const fleetDiagramRef = useRef(fleetDiagram);
    useEffect(() => { fleetDiagramRef.current = fleetDiagram; }, [fleetDiagram]);
    const openFleetDiagramRef = useRef(openFleetDiagram);
    useEffect(() => { openFleetDiagramRef.current = openFleetDiagram; }, [openFleetDiagram]);
    // Government's page and the record open on it.
    const govRef = useRef({ page: govPage, record: govRecord, form: govForm });
    useEffect(() => { govRef.current = { page: govPage, record: govRecord, form: govForm }; }, [govPage, govRecord, govForm]);
    const openGovernmentRef = useRef(openGovernment);
    useEffect(() => { openGovernmentRef.current = openGovernment; }, [openGovernment]);
    const replaceGovernmentRef = useRef(replaceGovernment);
    useEffect(() => { replaceGovernmentRef.current = replaceGovernment; }, [replaceGovernment]);
    // Intelligence's page, the subject open on it and the Index's filter.
    const intelRef = useRef({ page: intelPage, subject: intelSubject, tab: intelSubjectTab, has: intelHas, place: intelPlace, bulletinsTab: intelBulletinsTab });
    useEffect(() => { intelRef.current = { page: intelPage, subject: intelSubject, tab: intelSubjectTab, has: intelHas, place: intelPlace, bulletinsTab: intelBulletinsTab }; }, [intelPage, intelSubject, intelSubjectTab, intelHas, intelPlace, intelBulletinsTab]);
    const openIntelRef = useRef(openIntel);
    useEffect(() => { openIntelRef.current = openIntel; }, [openIntel]);
    const replaceIntelRef = useRef(replaceIntel);
    useEffect(() => { replaceIntelRef.current = replaceIntel; }, [replaceIntel]);
    // People Ops' page and tab.
    const peopleOpsRef = useRef({ page: peopleOpsPage, tab: peopleOpsTab });
    useEffect(() => { peopleOpsRef.current = { page: peopleOpsPage, tab: peopleOpsTab }; }, [peopleOpsPage, peopleOpsTab]);
    const openPeopleOpsRef = useRef(openPeopleOps);
    // The case open as People Ops' record, for Back and Forward onto a case address.
    const peopleOpsCaseRef = useRef(peopleOpsCase);
    useEffect(() => { peopleOpsCaseRef.current = peopleOpsCase; }, [peopleOpsCase]);
    useEffect(() => { openPeopleOpsRef.current = openPeopleOps; }, [openPeopleOps]);
    const replacePeopleOpsRef = useRef(replacePeopleOps);
    useEffect(() => { replacePeopleOpsRef.current = replacePeopleOps; }, [replacePeopleOps]);
    // The Academy's page and the record open on it.
    const academyRef = useRef({ page: academyPage, record: academyRecord });
    useEffect(() => { academyRef.current = { page: academyPage, record: academyRecord }; }, [academyPage, academyRecord]);
    const openAcademyRef = useRef(openAcademy);
    useEffect(() => { openAcademyRef.current = openAcademy; }, [openAcademy]);
    const replaceAcademyRef = useRef(replaceAcademy);
    useEffect(() => { replaceAcademyRef.current = replaceAcademy; }, [replaceAcademy]);
    // The Marketplace's page and the record open on it.
    const marketplaceRef = useRef({ page: marketplacePage, record: marketplaceRecord });
    useEffect(() => { marketplaceRef.current = { page: marketplacePage, record: marketplaceRecord }; }, [marketplacePage, marketplaceRecord]);
    const openMarketplaceRef = useRef(openMarketplace);
    useEffect(() => { openMarketplaceRef.current = openMarketplace; }, [openMarketplace]);
    const replaceMarketplaceRef = useRef(replaceMarketplace);
    useEffect(() => { replaceMarketplaceRef.current = replaceMarketplace; }, [replaceMarketplace]);
    // Alliances' page and the record open on it.
    const alliancesRef = useRef({ page: alliancePage, record: allianceRecord });
    useEffect(() => { alliancesRef.current = { page: alliancePage, record: allianceRecord }; }, [alliancePage, allianceRecord]);
    const openAlliancesRef = useRef(openAlliances);
    useEffect(() => { openAlliancesRef.current = openAlliances; }, [openAlliances]);
    const replaceAlliancesRef = useRef(replaceAlliances);
    useEffect(() => { replaceAlliancesRef.current = replaceAlliances; }, [replaceAlliances]);
    // The Wiki's section, the page open on it and the heading it scrolls to.
    const wikiRef = useRef({ tab: wikiTab, page: wikiPageId, heading: wikiHeading });
    useEffect(() => { wikiRef.current = { tab: wikiTab, page: wikiPageId, heading: wikiHeading }; }, [wikiTab, wikiPageId, wikiHeading]);
    const openWikiRef = useRef(openWiki);
    useEffect(() => { openWikiRef.current = openWiki; }, [openWiki]);
    // Which v15 case-file record the app still holds (Back or Forward onto its entry reopens it; lib/addressable.ts heldHrCaseView).
    const heldCaseRef = useRef({ applicant: selectedHRApplicant !== null });
    useEffect(() => { heldCaseRef.current = { applicant: selectedHRApplicant !== null }; }, [selectedHRApplicant]);
    // Quartermaster's targets (the armoury's place, the Q-Record's member).
    const qmTargetRef = useRef({ place: qmPlace, holder: qmHolder, item: storeItem });
    useEffect(() => { qmTargetRef.current = { place: qmPlace, holder: qmHolder, item: storeItem }; }, [qmPlace, qmHolder, storeItem]);
    const openQuartermasterRef = useRef(openQuartermaster);
    useEffect(() => { openQuartermasterRef.current = openQuartermaster; }, [openQuartermaster]);
    const openStoreItemRef = useRef(openStoreItem);
    useEffect(() => { openStoreItemRef.current = openStoreItem; }, [openStoreItem]);
    // The unit page's unit, and the way there.
    const unitDetailRef = useRef(selectedUnitDetailId);
    useEffect(() => { unitDetailRef.current = selectedUnitDetailId; }, [selectedUnitDetailId]);
    const viewUnitDetailRef = useRef(viewUnitDetail);
    useEffect(() => { viewUnitDetailRef.current = viewUnitDetail; }, [viewUnitDetail]);
    // The unit page's tab, and the way to another on the same unit.
    const unitTabRef = useRef(unitTab);
    useEffect(() => { unitTabRef.current = unitTab; }, [unitTab]);
    const switchUnitTabRef = useRef(switchUnitTab);
    useEffect(() => { switchUnitTabRef.current = switchUnitTab; }, [switchUnitTab]);
    // The roster's tab and week.
    const rosterRef = useRef({ tab: rosterTab, week: rosterWeek });
    useEffect(() => { rosterRef.current = { tab: rosterTab, week: rosterWeek }; }, [rosterTab, rosterWeek]);
    const openRosterRef = useRef(openRoster);
    useEffect(() => { openRosterRef.current = openRoster; }, [openRoster]);
    // v16 Events EB: Operations' tab, and the event page's event and the way there.
    const opsTabRef = useRef(opsTab);
    useEffect(() => { opsTabRef.current = opsTab; }, [opsTab]);
    const broadcastsTabRef = useRef(broadcastsTab);
    useEffect(() => { broadcastsTabRef.current = broadcastsTab; }, [broadcastsTab]);
    const openBroadcastsRef = useRef(openBroadcasts);
    useEffect(() => { openBroadcastsRef.current = openBroadcasts; }, [openBroadcasts]);
    const openOperationsRef = useRef(openOperations);
    useEffect(() => { openOperationsRef.current = openOperations; }, [openOperations]);
    // Dispatch's and Service requests' tabs, and the way there.
    const tabbedRef = useRef({ dispatch: dispatchTab, requests: requestsTab });
    useEffect(() => { tabbedRef.current = { dispatch: dispatchTab, requests: requestsTab }; }, [dispatchTab, requestsTab]);
    const openDispatchRef = useRef(openDispatch);
    useEffect(() => { openDispatchRef.current = openDispatch; }, [openDispatch]);
    const openRequestsRef = useRef(openRequests);
    useEffect(() => { openRequestsRef.current = openRequests; }, [openRequests]);
    // The scope, the week and the day, and the way there.
    const weekRef = useRef({ scope: weekScope, offset: weekOffset, day: weekDay });
    useEffect(() => { weekRef.current = { scope: weekScope, offset: weekOffset, day: weekDay }; }, [weekScope, weekOffset, weekDay]);
    const openWeekRef = useRef(openWeek);
    useEffect(() => { openWeekRef.current = openWeek; }, [openWeek]);
    const eventIdRef = useRef(selectedEventId);
    useEffect(() => { eventIdRef.current = selectedEventId; }, [selectedEventId]);
    const viewEventRef = useRef(viewEvent);
    useEffect(() => { viewEventRef.current = viewEvent; }, [viewEvent]);
    // The state tabs Service requests draws for this viewer; when they come or go (a permission withdrawn, the boot's Client
    // fact) the writer puts the entry right in place.
    const requestTabsShown = holdsRequestTabs(isClientTier(currentUser, orgMeta), hasPermission);
    const requestTabsShownRef = useRef(requestTabsShown);
    const gateRef = useRef<ViewGateContext | null>(null);
    useEffect(() => {
        gateRef.current = {
            hasPermission,
            isClient: isClientTier(currentUser, orgMeta),
            features: orgMeta?.features as ViewGateContext['features'],
            governmentsEnabled: governmentsFeatureConfig?.enabled === true,
        };
    });

    // History (shell session).
    //  - addressRef: the canonical address of what is on screen — the last one the sync
    //    effect computed. A refused Back is written back to it; a late answer to a Back
    //    is dropped when it has changed (the viewer moved on).
    //  - paintedRef: false until the sync effect has run once after boot. That first run
    //    is the boot paint (replaceState); every later run is a navigation (pushState).
    //  - applyingRef: true from the moment a popstate changes navigation state until the
    //    sync effect has written for it — that one write replaces instead of pushing.
    //  - popSeqRef: each popstate (and unmount) supersedes the previous one's continuation.
    //  - replaceSeqRef: the last console correction written. A render carrying a newer count is a correction
    //    to what the console drew: its write replaces.
    //  - latestRef: the setters and the toast, read by the listener without re-registering.
    const addressRef = useRef<string | null>(null);
    const paintedRef = useRef(false);
    //  - bootAskedRef: the page changes asked for once the boot's own were (the bare-address path): one landed past it before
    //    the paint is the member's, and the paint pushes it instead of replacing the entry they arrived on.
    const bootAskedRef = useRef<number | null>(null);
    const applyingRef = useRef(false);
    const popSeqRef = useRef(0);
    const replaceSeqRef = useRef(consoleReplaceSeq);
    //  - heldPushRef: the push-or-replace of a write held back (People Ops' bare landing, below), carried by the write after it.
    const heldPushRef = useRef<boolean | null>(null);
    const selfId = currentUser?.id ?? null;
    const latestRef = useRef({ setActiveView, viewRequestDetails, viewMemberProfile, openMe, addToast, selfId, viewOperationDetails, openSettle, setOperationTab, openConsole, replaceConsole, setRecordTab, readEntityNow });
    useEffect(() => { latestRef.current = { setActiveView, viewRequestDetails, viewMemberProfile, openMe, addToast, selfId, viewOperationDetails, openSettle, setOperationTab, openConsole, replaceConsole, setRecordTab, readEntityNow }; });

    // Home is held back until the address has settled, and never past the limit (hooks/useAddressHold.ts).
    useEffect(() => {
        if (!onSettled) return undefined;
        if (bootDone) {
            onSettled();
            return undefined;
        }
        const limit = setTimeout(onSettled, ADDRESS_HOLD_MS);
        return () => clearTimeout(limit);
    }, [bootDone, onSettled]);

    /**
     * A member address, applied through the gate (boot and Back alike). True when it navigated.
     * The view key is `me` for yourself and `member-record` for anyone else. Your own id is gated
     * on `me` too: a Client has no record and no me surface (the manifest refuses them `me`).
     */
    const applyMember = (id: string, mayOpen: (view: string) => boolean, tab: RecordTab = 'record'): boolean => {
        const { openMe: me, viewMemberProfile: open, addToast: toast, selfId: self } = latestRef.current;
        const target = memberAddressTarget(id, self);
        if (!target) return false;
        if (target.kind === 'self') {
            if (!mayOpen('me')) {
                notice(toast, VIEW_NOTICE, 'It is outside what you can see.');
                return false;
            }
            // Your own record's tab rides too (Overview, Service, Awards, Profile are me tabs.
            me(meTabOfRecord(tab));
            return true;
        }
        if (!mayOpen('member-record')) {
            notice(toast, VIEW_NOTICE, 'It is outside what you can see.');
            return false;
        }
        open(target.id, tab);
        return true;
    };
    const applyMemberRef = useRef(applyMember);
    useEffect(() => { applyMemberRef.current = applyMember; });

    useEffect(() => {
        if (bootRef.current === null) {
            let address: Address = parseAddress(window.location.search);
            // A pushed notice's What's coming card or changelog line, held for its page as it opens (lib/help/landing.ts).
            landHelp(window.location.search);
            // The stash is consumed on EVERY authed mount, used only when the live address
            // is empty: a stash that outlived one login would replay a stale link on the next.
            const stashed = takePendingStash();
            // A followed stash hands the changelog the version anchor it kept (the callback stripped the live one).
            if (!hasAddress(address)) { address = stashed.address; holdChangelogAnchor(stashed.anchor); }
            bootRef.current = address;
        }
        const address = bootRef.current;
        // The member moved on: any change of view since the boot (Operations then Home included), or a press the shell
        // counts as a decline (Home pressed on Home, any press after the hold's limit).
        const movesAtBoot = viewMovesRef.current;
        const movedOn = () => viewMovesRef.current !== movesAtBoot || declined?.current === true;
        let cancelled = false;

        // The gate effect above has run by now; with no context at all, nothing gated opens. A Marketplace address while its
        // live-work reads are out (or one could not be read) is opened, and the view's own guard (DashboardApp) sends the
        // viewer home once they answer if no live work remains.
        const mayOpen = (view: string) => gateRef.current !== null
            && (canOpenView(view, gateRef.current) || (view === MARKETPLACE_VIEW && heldOnMarketplace(gateRef.current.marketplace)));
        // A Government address naming a case or a judgment opens for any member who is not a Client (the case-only frame).
        const mayOpenGovernment = (a: Address) => gateRef.current !== null && canOpenGovernmentAddress(a.govRecord, gateRef.current);

        if (!address.entity) {
            // Sync paths settle in a microtask so no state is set inside the effect body
            // and a StrictMode re-run's cleanup can still cancel this one.
            void Promise.resolve().then(() => {
                if (cancelled) return;
                if (address.view === RADIO_LINK) {
                    // A voice notice's push: the dock opens where the member is; nothing navigates.
                    setIsRadioOpen(true);
                } else if (address.view && (address.view === 'government' ? mayOpenGovernment(address) : mayOpen(address.view))) {
                    // `me` opens on the tab the address names (`?view=me&tab=profile`), Record by default.
                    if (address.view === 'me') openMe(meTabOpening(address.tab, mayOpen('academy')));
                    // The console opens on the page the address names, through the console's own gate.
                    else if (address.view === 'admin') {
                        const page = gateRef.current !== null ? consoleAddressPage(address.page ?? 'home', address.pageFallbacks, gateRef.current) : null;
                        // An old page's address is a correction to its new place, never history (replaceConsole).
                        if (page !== null && address.consoleRetired) replaceConsole(page, address.item ?? null);
                        else if (page !== null) openConsole(page, address.item ?? null, address.recordTab ?? 'record');
                        else {
                            openConsole('home', null);
                            notice(addToast, VIEW_NOTICE, 'It is outside what you can see.');
                        }
                    } else if (address.view === 'finances') {
                        // Finances opens on the page the address names; the shell lands a page the viewer cannot open on the Treasury.
                        openFinancesRef.current(address.financePage ?? 'treasury', address.entry ?? null, address.financeWho ?? null, address.financeSearch ?? null, address.financeStatement ?? null);
                    } else if (address.view === 'fleet') {
                        // Fleet opens on the destination the address names (none: the viewer's landing); the shell lands a
                        // destination the viewer cannot open on their landing.
                        openFleetRef.current(address.fleetPage ?? null, null, address.fleetQuery ?? {});
                    } else if (address.view === 'government') {
                        // Government opens on the page and record the address names; an old tab word is a correction to
                        // its page (replaced, never history). The shell lands a page the viewer cannot open.
                        if (address.govLegacy) replaceGovernmentRef.current(address.govPage ?? 'overview', address.govRecord ?? null, address.govForm ?? null);
                        else openGovernmentRef.current(address.govPage ?? 'overview', address.govRecord ?? null, null, address.govForm ?? null);
                    } else if (address.view === 'intel') {
                        // Intelligence opens on the page and filter the address names; an old address (`?view=warrants`, an
                        // old tab word) is a correction to its new place (replaced, never history). The shell lands a page
                        // the viewer cannot open, and drops the advisory filter for a viewer who cannot see advisories.
                        const open = address.intelLegacy ? replaceIntelRef.current : openIntelRef.current;
                        open(address.intelPage ?? 'index', { has: address.intelHas ?? null, place: address.intelPlace ?? null, bulletinsTab: address.intelBulletinsTab ?? null, landing: address.intelPage === undefined });
                    } else if (address.view === PEOPLE_OPS_VIEW) {
                        // People Ops opens on the page and tab the address names (none: the viewer's landing, which the shell
                        // names); an old address (`?view=hr`, a state-only case-file view) is a correction to the landing
                        // (replaced, never history).
                        const open = address.peopleOpsLegacy ? replacePeopleOpsRef.current : openPeopleOpsRef.current;
                        open(address.peopleOpsPage ?? null, { tab: address.peopleOpsTab ?? null, unitTab: address.peopleOpsUnitTab });
                    } else if (address.view === ACADEMY_VIEW) {
                        // The Academy opens on the page or record the address names (none: the viewer's landing, which the
                        // shell names); an old tab word is a correction to its page (replaced, never history).
                        const open = address.academyLegacy ? replaceAcademyRef.current : openAcademyRef.current;
                        open(address.academyPage ?? null, { record: address.academyRecord ?? null });
                    } else if (address.view === MARKETPLACE_VIEW) {
                        // The Marketplace opens on the page or record the address names (none: the viewer's landing, which the shell
                        // names); an old tab word or view key is a correction to its place (replaced, never history).
                        const open = address.marketplaceLegacy ? replaceMarketplaceRef.current : openMarketplaceRef.current;
                        open(address.marketplacePage ?? null, { record: address.marketplaceRecord ?? null });
                    } else if (address.view === ALLIANCES_VIEW) {
                        // Alliances opens on the page or record the address names (none: the viewer's landing, which the shell
                        // names); a v15 tab word is a correction to its page (replaced, never history).
                        const open = address.allianceLegacy ? replaceAlliancesRef.current : openAlliancesRef.current;
                        open(address.alliancePage ?? null, { record: address.allianceRecord ?? null });
                    } else if (address.view === 'quartermaster' || address.view === 'quartermaster-record') {
                        // The armoury on the place the address names, a Q-Record on its member (the reads gate them).
                        openQuartermasterRef.current(address.view, { place: address.qmPlace ?? null, holder: address.holder ?? null, item: address.storeItem ?? null });
                    } else if (address.view === 'warehouse' || address.view === 'blueprints-registry' || address.view === 'blueprints') {
                        // The Warehouse's Stock or the Blueprints Registry on the item the address names, the craft requests on
                        // the build (11-22; the page finds it in its own gated read; one it does not hold opens the page as it
                        // is).
                        openStoreItemRef.current(address.view, address.storeItem ?? null);
                    } else if (address.view === 'roster') {
                        // Personnel on the tab and week the address names (the gap notice's link); the view lands a tab the
                        // viewer may not open on the Roster.
                        openRosterRef.current(address.rosterTab ?? null, address.rosterWeek ?? null);
                    } else if (address.view === 'operations') {
                        // v16 Events EB: Operations on the tab the address names (none: the board).
                        openOperationsRef.current(address.opsTab ?? null);
                    } else if (address.view === 'broadcasts') {
                        // Broadcasts on the tab the address names (none; the view lands a tab the viewer does not have on the
                        // one they do.
                        openBroadcastsRef.current(address.broadcastsTab ?? null);
                    } else if (address.view === 'dispatch') {
                        // Dispatch on the tab the address names (none: the CAD).
                        openDispatchRef.current(address.dispatchTab ?? null);
                    } else if (address.view === 'requests') {
                        // Service requests on the state tab the address names (none: Open). A viewer who has no state
                        // tabs opens their own list, and the boot paint drops the word.
                        openRequestsRef.current(requestsTabFor(address, gateRef.current));
                    } else if (address.view === WEEK_VIEW) {
                        // On the scope, week and day the address names (none; Mine, this week, today); the page lands a
                        // scope the viewer is not offered on Mine.
                        openWeekRef.current(address.weekScope ?? 'mine', address.weekOffset ?? 0, address.weekDay ?? null);
                    } else if (address.view === ENTITY_VIEWS.page) {
                        // The Wiki on the section the address names (Home when none).
                        openWikiRef.current(address.wikiTab ?? 'home');
                    } else {
                        // An ask's answer opens Arrange on the home once (`?view=dashboard&arrange=1`).
                        if (address.arrange) requestHomeArrange();
                        setActiveView(address.view);
                    }
                } else if (address.view && gateRef.current !== null && heldViewTarget(address.view, gateRef.current) !== null) {
                    // A followed link to a page the member cannot open, whose gate a member may ask for: the card at the top
                    // of the page they stay on (components/layout/HeldCard.tsx). Any other refused view stays dropped.
                    showHeldCard({ view: address.view, on: activeViewRef.current });
                }
                bootAskedRef.current = pageChangesAsked();
                afterViewChange(() => setBootDone(true));
            });
            return () => { cancelled = true; };
        }

        const { kind, id } = address.entity;
        if (kind === 'subject') {
            // A subject opens on Intelligence, behind its gate; its file reads itself (one 404 for anything it may not show).
            void Promise.resolve().then(() => {
                if (cancelled) return;
                if (mayOpen(ENTITY_VIEWS.subject)) openIntelRef.current('index', { subject: id, tab: address.intelTab ?? null });
                else notice(addToast, VIEW_NOTICE, 'It is outside what you can see.');
                afterViewChange(() => setBootDone(true));
            });
            return () => { cancelled = true; };
        }
        if (kind === 'case') {
            // A case opens on People Ops, behind its gate; its file reads itself (one 404 for anything it may not show). An old
            // link to the retired application file (`view=case-file-detail&case=<uuid>`) is read as the case's own.
            void Promise.resolve().then(() => {
                if (cancelled) return;
                // The case-only frame: any member who is not a Client opens a case's address (its read decides).
                if (gateRef.current !== null && canOpenPeopleOpsAddress(id, gateRef.current)) openPeopleOpsRef.current(null, { caseId: id });
                else notice(addToast, VIEW_NOTICE, 'It is outside what you can see.');
                afterViewChange(() => setBootDone(true));
            });
            return () => { cancelled = true; };
        }
        if (kind === 'page') {
            // A wiki page opens on the Wiki, behind its gate, scrolled to the heading the address names; the page reads itself
            // (one 404 for a page missing, another org's or one the viewer may not read).
            void Promise.resolve().then(() => {
                if (cancelled) return;
                if (mayOpen(ENTITY_VIEWS.page)) openWikiRef.current('home', { page: id, heading: address.wikiSection ?? null });
                else notice(addToast, VIEW_NOTICE, 'It is outside what you can see.');
                afterViewChange(() => setBootDone(true));
            });
            return () => { cancelled = true; };
        }
        if (kind === 'event') {
            // v16 Events EB: an event opens on its page, behind the Operations gate; the page reads itself (the ONE 404).
            void Promise.resolve().then(() => {
                if (cancelled) return;
                if (mayOpen(ENTITY_VIEWS.event)) viewEventRef.current(id);
                else notice(addToast, VIEW_NOTICE, 'It is outside what you can see.');
                afterViewChange(() => setBootDone(true));
            });
            return () => { cancelled = true; };
        }
        if (kind === 'unit') {
            // A unit opens on its page, behind the org chart's gate; the page reads itself (one 404 for a unit not here).
            void Promise.resolve().then(() => {
                if (cancelled) return;
                if (mayOpen(ENTITY_VIEWS.unit)) viewUnitDetailRef.current(Number(id), address.unitTab ?? 'overview');
                else notice(addToast, VIEW_NOTICE, 'It is outside what you can see.');
                afterViewChange(() => setBootDone(true));
            });
            return () => { cancelled = true; };
        }
        if (kind === 'hull') {
            // A hull opens on the Fleet view, behind its gate; the record reads itself (one 404 for anything it may not show).
            void Promise.resolve().then(() => {
                if (cancelled) return;
                if (mayOpen(ENTITY_VIEWS.hull)) openFleetRef.current(null, Number(id));
                else notice(addToast, VIEW_NOTICE, 'It is outside what you can see.');
                afterViewChange(() => setBootDone(true));
            });
            return () => { cancelled = true; };
        }
        if (kind === 'diagram') {
            // A diagram opens on the Fleet view, behind its gate; the record reads itself (the read's ONE 404).
            void Promise.resolve().then(() => {
                if (cancelled) return;
                if (mayOpen(ENTITY_VIEWS.diagram)) openFleetDiagramRef.current(id);
                else notice(addToast, VIEW_NOTICE, 'It is outside what you can see.');
                afterViewChange(() => setBootDone(true));
            });
            return () => { cancelled = true; };
        }
        if (kind === 'member') {
            void Promise.resolve().then(() => {
                if (cancelled) return;
                applyMemberRef.current(id, mayOpen, address.recordTab ?? 'record');
                afterViewChange(() => setBootDone(true));
            });
            return () => { cancelled = true; };
        }
        if (kind === 'operation') {
            const openOperation = async () => {
                // A microtask first, like the EAM: a StrictMode re-run cancels the first run before it reads.
                await Promise.resolve();
                if (cancelled) return;
                if (!mayOpen(ENTITY_VIEWS.operation)) {
                    notice(addToast, VIEW_NOTICE, 'It is outside what you can see.');
                    afterViewChange(() => setBootDone(true));
                    return;
                }
                let row: unknown = null;
                let failed = false;
                try {
                    if (inflightRef.current === null) {
                        inflightRef.current = readOperation(id, address.opSettle === true, {
                            mayHoldInvite: gateRef.current?.hasPermission('operations:manage') === true,
                            stillWanted: () => mountedRef.current && !movedOn(),
                        });
                    }
                    row = await inflightRef.current;
                } catch {
                    failed = true;
                }
                if (cancelled) return;
                const navigatedAway = movedOn();
                // Only the operation asked for opens (a stub carries its id too: the screen asks for the code).
                const isTheRow = !!row && typeof row === 'object' && (row as { id?: unknown }).id === id;
                if (!navigatedAway) {
                    if (isTheRow && !failed) {
                        // Lane 7: a Settle address opens the operation's Settle page (the page holds its own gate).
                        if (address.opSettle) openSettle(row as Parameters<typeof openSettle>[0]);
                        else viewOperationDetails(row as Parameters<typeof viewOperationDetails>[0], address.opTab ?? null);
                    } else {
                        setActiveView('operations');
                        notice(addToast, OPERATION_NOTICE, failed
                            ? 'The server did not answer. Try the link again.'
                            : 'It may no longer exist, or it is outside what you can see.');
                    }
                } else {
                    dropHandedRead(id);
                }
                afterViewChange(() => setBootDone(true));
            };
            void openOperation();
            return () => { cancelled = true; };
        }
        if (kind === 'eam') {
            void (async () => {
                // A microtask first: StrictMode's cleanup runs synchronously after the mount, so the
                // first run is cancelled HERE, before anything is read — one resolution (one read, at
                // most one notice), whatever the re-runs.
                await Promise.resolve();
                if (cancelled) return;
                const gate = gateRef.current;
                if (gate !== null) {
                    await openEamRef.current(id, gate, {
                        // The viewer moved on while the read was out: their navigation wins.
                        stillWanted: () => !movedOn(),
                    });
                }
                if (cancelled) return;
                afterViewChange(() => setBootDone(true));
            })();
            return () => { cancelled = true; };
        }
        const open = async () => {
            // A microtask first, like the operation: by then the shell has said whose app this is (lib/screenPreload.ts).
            await Promise.resolve();
            if (cancelled) return;
            let row: unknown = null;
            let failed = false;
            try {
                if (inflightRef.current === null) inflightRef.current = readRequest(latestRef.current.readEntityNow, id);
                row = await inflightRef.current;
            } catch {
                failed = true;
            }
            if (cancelled) return;
            // The viewer moved on while the fetch was out: their navigation wins and the
            // late answer is dropped rather than yanking them to it.
            const navigatedAway = movedOn();
            // Only the row we asked for opens: a truthy non-row (an error envelope, a
            // different id) must not become `request=undefined` in the address bar.
            const isTheRow = !!row && typeof row === 'object' && (row as { id?: unknown }).id === id;
            if (!navigatedAway) {
                if (isTheRow && !failed) {
                    viewRequestDetails(row as Parameters<typeof viewRequestDetails>[0]);
                } else {
                    setActiveView('requests');
                    notice(addToast, REQUEST_NOTICE, failed
                        ? 'The server did not answer. Try the link again.'
                        : 'It may no longer exist, or it is outside what you can see.');
                }
            } else {
                dropHandedRequest(id);
            }
            afterViewChange(() => setBootDone(true));
        };
        void open();
        return () => { cancelled = true; };
        // Mount-only by design: the captured address, not the deps, is what a re-run
        // applies; the setters and hooks read through refs are stable.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    useEffect(() => {
        if (!bootDone) return;
        const entity = activeView === 'request-detail' && selectedRequest
            ? { kind: 'request' as const, id: selectedRequest.id }
            : activeView === 'member-record' && viewingMemberId !== null
                ? { kind: 'member' as const, id: String(viewingMemberId) }
                : activeView === 'broadcasts' && viewingEamId !== null
                    ? { kind: 'eam' as const, id: viewingEamId }
                    : (activeView === 'operation-detail' || activeView === OPERATION_SETTLE_VIEW) && selectedOperation
                        ? { kind: 'operation' as const, id: selectedOperation.id }
                        : activeView === 'fleet' && fleetHull !== null
                            ? { kind: 'hull' as const, id: String(fleetHull) }
                            : activeView === 'fleet' && fleetDiagram !== null
                                ? { kind: 'diagram' as const, id: fleetDiagram }
                            : activeView === 'intel' && intelSubject !== null
                                ? { kind: 'subject' as const, id: intelSubject }
                                : activeView === 'unit-detail' && selectedUnitDetailId !== null
                                    ? { kind: 'unit' as const, id: String(selectedUnitDetailId) }
                                    : activeView === ENTITY_VIEWS.event && selectedEventId
                                    ? { kind: 'event' as const, id: selectedEventId }
                                    : activeView === PEOPLE_OPS_VIEW && peopleOpsCase
                                        ? { kind: 'case' as const, id: peopleOpsCase }
                                        : activeView === ENTITY_VIEWS.page && wikiPageId
                                            ? { kind: 'page' as const, id: wikiPageId }
                                            : undefined;
        // `me` carries its tab — the one MeView shows, which is Record when Learning is named but shut.
        const learningOpen = gateRef.current !== null && canOpenView('academy', gateRef.current);
        const tab = activeView === 'me' ? meTabOpening(meTab, learningOpen) : undefined;
        // An operation carries its tab once one was named or chosen (null: the tab its status opens).
        const opTab = entity?.kind === 'operation' && activeView === 'operation-detail' ? operationTab ?? undefined : undefined;
        // A unit's page carries its tab (Overview is the bare page).
        const unitTabAddress: Address = entity?.kind === 'unit' && unitTab !== 'overview' ? { unitTab } : {};
        // Lane 7: the operation's Settle page is its own address (`view=operation-settle`), carrying no tab.
        const opSettle: Address = entity?.kind === 'operation' && activeView === OPERATION_SETTLE_VIEW ? { opSettle: true } : {};
        // The console carries its page and item (Home with no item is the bare `?view=admin`).
        const page = activeView === 'admin' ? consolePage : undefined;
        const item = activeView === 'admin' ? consoleItem ?? undefined : undefined;
        // Finances carries its page and the ledger entry open on it (the Treasury with nothing open is the bare `?view=finances`).
        // The Ledger carries its search (`q=`) too.
        const fin: Address = activeView === 'finances' ? { financePage, entry: financeEntry ?? undefined, financeWho: financeWho ?? undefined, financeSearch: financeSearch ?? undefined, financeStatement: financeStatement ?? undefined } : {};
        // Fleet carries its destination when one was named (the landing is the bare `?view=fleet`); a hull is the entity.
        const fleet: Address = activeView === 'fleet' && fleetHull === null && fleetDiagram === null && fleetPage !== null ? { fleetPage, fleetQuery } : {};
        // Government carries its page and the record open on it (the Overview with nothing open is the bare view).
        const gov: Address = activeView === 'government' ? { govPage, govRecord: govRecord ?? undefined, govForm: govForm ?? undefined } : {};
        // Intelligence carries its page and the Index's filter (no page named, the landing, is the bare view); a subject is
        // the entity, with its tab (Assessment is never written).
        const intel: Address = activeView === 'intel'
            ? (intelSubject === null ? { intelPage: intelLanding ? undefined : intelPage, intelHas: intelHas ?? undefined, intelPlace: intelPlace ?? undefined, intelBulletinsTab: intelBulletinsTab ?? undefined } : { intelTab: intelSubjectTab ?? undefined })
            : {};
        // People Ops carries its page and tab (the landing, before the shell names it, is the bare view). On My
        // unit, the unit page's tab too (`utab=`; the writer keeps it to My unit).
        const po: Address = activeView === PEOPLE_OPS_VIEW ? { peopleOpsPage: peopleOpsPage ?? undefined, peopleOpsTab: peopleOpsTab ?? undefined, peopleOpsUnitTab: unitTab } : {};
        // The Academy carries its page or the record open on it (the landing, before the shell names it, is the bare view).
        const academy: Address = activeView === ACADEMY_VIEW ? { academyPage: academyPage ?? undefined, academyRecord: academyRecord ?? undefined } : {};
        // The Marketplace carries its page or the record open on it (the landing, before the shell names it, is the bare view).
        const market: Address = activeView === MARKETPLACE_VIEW ? { marketplacePage: marketplacePage ?? undefined, marketplaceRecord: marketplaceRecord ?? undefined } : {};
        // Alliances carries its page or the record open on it (the landing, before the shell names it, is the bare view).
        const allies: Address = activeView === ALLIANCES_VIEW ? { alliancePage: alliancePage ?? undefined, allianceRecord: allianceRecord ?? undefined } : {};
        // The Wiki carries its section (Home is the bare view), or the page open (the entity) and its heading.
        const wiki: Address = activeView === ENTITY_VIEWS.page ? (wikiPageId ? { wikiSection: wikiHeading ?? undefined } : { wikiTab }) : {};
        // The armoury carries its place and a Q-Record its member, when one is named.
        const qm: Address = activeView === 'quartermaster' ? { ...(qmPlace !== null ? { qmPlace } : {}), ...(storeItem !== null ? { storeItem } : {}) }
            : activeView === 'quartermaster-record' && qmHolder !== null ? { holder: qmHolder }
                // The Warehouse's Stock and the Blueprints Registry carry the item they are open on.
                : (activeView === 'warehouse' || activeView === 'blueprints-registry' || activeView === 'blueprints') && storeItem !== null ? { storeItem } : {};
        // Personnel carries its Cover or Rota tab and the week shown (the Roster is the bare view).
        const roster: Address = activeView === 'roster' && rosterTab !== null ? { rosterTab, rosterWeek: rosterWeek ?? undefined } : {};
        // v16 Events EB: Operations carries its Events tab (the board is the bare view).
        const ops: Address = activeView === 'operations' && opsTab !== null ? { opsTab } : {};
        // Broadcasts carries its Notices tab (the emergency messages, and a message open, are the bare view).
        const bcast: Address = activeView === 'broadcasts' && broadcastsTab !== null && viewingEamId === null ? { broadcastsTab } : {};
        // Dispatch carries its MDT tab, Service requests its state tab (the CAD and Open are the bare views), and only to a
        // viewer it draws the state tabs for.
        const tabbed: Address = activeView === 'dispatch' && dispatchTab !== null ? { dispatchTab }
            : activeView === 'requests' && requestsTab !== null && requestTabsShown ? { requestsTab } : {};
        // My unit or The org, a week other than this one, and the chosen day (Mine, this week, today.
        const week: Address = activeView === WEEK_VIEW
            ? { weekScope: weekScope !== 'mine' ? weekScope : undefined, weekOffset: weekOffset !== 0 ? weekOffset : undefined, weekDay: weekDay ?? undefined }
            : {};
        // A member's record and the console's record page carry the record's tab (Overview is never written).
        const onRecord = entity?.kind === 'member' || (activeView === 'admin' && isConsoleRecordItem(consolePage, consoleItem));
        const rec: Address = onRecord ? { recordTab } : {};
        // Your OWN record reached as a member (your chip, row or search result, a bare `member-record`) is MeView, whose
        // tab is `meTab`, never `recordTab`. Once it is on another tab the address is your own surface's, so the tab is
        // written: Back walks it and a reload lands on it. On Overview the address stays as it was reached.
        const selfTab = activeView === 'member-record' && (viewingMemberId === null || viewingMemberId === selfId)
            ? meTabOpening(meTab, learningOpen) : 'record';
        const next = selfTab !== 'record'
            ? formatAddress(window.location.pathname, { view: 'me', tab: selfTab })
            : formatAddress(window.location.pathname, { view: activeView, entity, tab, opTab, ...opSettle, page, item, ...fin, ...fleet, ...gov, ...intel, ...po, ...academy, ...market, ...allies, ...wiki, ...qm, ...roster, ...ops, ...bcast, ...tabbed, ...week, ...rec, ...unitTabAddress });
        addressRef.current = next;
        // A console correction (replaceConsole) arrives in the same render as the page and item it corrected to.
        const corrected = consoleReplaceSeq !== replaceSeqRef.current;
        replaceSeqRef.current = consoleReplaceSeq;
        // The state tabs came or went while the list is open: a correction too, never a step.
        const tabsMoved = activeView === 'requests' && requestTabsShown !== requestTabsShownRef.current;
        requestTabsShownRef.current = requestTabsShown;
        // The boot paint, the write that follows a Back/Forward, and a console correction fix the entry the
        // browser is on; every other write is a navigation and mints an entry. The flags settle even when
        // nothing is written (the bar was already canonical), so the NEXT navigation is still a push.
        const pressedBeforePaint = !paintedRef.current && bootAskedRef.current !== null && pageChangesLanded() > bootAskedRef.current;
        const push = heldPushRef.current ?? ((paintedRef.current || pressedBeforePaint) && !applyingRef.current && !corrected && !tabsMoved);
        paintedRef.current = true;
        applyingRef.current = false;
        // The entry a Back or Forward drew is settled (the scrollers read it in this commit's layout, before now).
        endHistoryReplay();
        // People Ops' bare landing is never written. The shell names the landing at once (a correction), and THAT write
        // carries this one's push or replace: walking in is one entry, and walking in on the landing is none.
        if (activeView === PEOPLE_OPS_VIEW && peopleOpsPage === null && !peopleOpsCase) {
            heldPushRef.current = push;
            return;
        }
        // The Academy's bare landing likewise: the shell names it, and that write carries this one's push or replace.
        if (activeView === ACADEMY_VIEW && academyPage === null && academyRecord === null) {
            heldPushRef.current = push;
            return;
        }
        // The Marketplace's bare landing likewise.
        if (activeView === MARKETPLACE_VIEW && marketplacePage === null && marketplaceRecord === null) {
            heldPushRef.current = push;
            return;
        }
        // Alliances' bare landing likewise.
        if (activeView === ALLIANCES_VIEW && alliancePage === null && allianceRecord === null) {
            heldPushRef.current = push;
            return;
        }
        heldPushRef.current = null;
        if (next === currentAddress()) return;
        try {
            if (push) window.history.pushState(null, document.title, next);
            else window.history.replaceState(window.history.state, document.title, next);
        } catch {
            // A path the browser refuses to rewrite (formatAddress already refuses the
            // scheme-relative `//host` shape) must never take the whole authed tree down.
        }
    }, [bootDone, activeView, selectedRequest, viewingMemberId, selfId, meTab, recordTab, viewingEamId, selectedOperation, operationTab, consolePage, consoleItem, consoleReplaceSeq, financePage, financeEntry, financeWho, financeSearch, financeStatement, fleetPage, fleetHull, fleetQuery, fleetDiagram, govPage, govRecord, govForm, intelPage, intelSubject, intelSubjectTab, intelHas, intelPlace, intelBulletinsTab, intelLanding, peopleOpsPage, peopleOpsTab, peopleOpsCase, academyPage, academyRecord, marketplacePage, marketplaceRecord, alliancePage, allianceRecord, wikiTab, wikiPageId, wikiHeading, qmPlace, qmHolder, storeItem, rosterTab, rosterWeek, selectedUnitDetailId, unitTab, opsTab, broadcastsTab, dispatchTab, requestsTab, requestTabsShown, selectedEventId, weekScope, weekOffset, weekDay]);

    useEffect(() => {
        if (!bootDone) return;
        // The entry the browser landed on is corrected to the screen that is showing —
        // after a refusal, or when the entry named the screen already on.
        const writeBack = () => {
            endHistoryReplay();
            const current = addressRef.current;
            if (current === null || current === currentAddress()) return;
            try {
                window.history.replaceState(window.history.state, document.title, current);
            } catch {
                // As above: a refused rewrite is not a reason to unmount the tree.
            }
        };
        const onPopState = () => {
            const seq = ++popSeqRef.current;
            applyingRef.current = false;
            // What this entry draws is a return (a module shell lands where the reader was), until it is settled.
            beginHistoryReplay();
            const address = parseAddress(window.location.search);
            const { setActiveView: go, viewRequestDetails: openRequest, addToast: toast } = latestRef.current;
            const mayOpen = (view: string) => gateRef.current !== null && canOpenView(view, gateRef.current);

            if (!address.entity) {
                const view = address.view;
                if (!view) {
                    writeBack();
                    return;
                }
                // A Government entry asks the one rule (a case or a judgment opens for any member who is not a Client).
                const may = view === 'government' ? gateRef.current !== null && canOpenGovernmentAddress(address.govRecord, gateRef.current) : mayOpen(view);
                if (!may) {
                    // A page whose gate a member may ask for draws the card on the page they stay on, in place of the
                    // toast (never inside the console, which has no page area for it).
                    const held = gateRef.current !== null && activeViewRef.current !== 'admin' ? heldViewTarget(view, gateRef.current) : null;
                    if (held !== null) showHeldCard({ view, on: activeViewRef.current });
                    else notice(toast, VIEW_NOTICE, 'It is outside what you can see.');
                    writeBack();
                    return;
                }
                if (view === 'me') {
                    // The entry names a tab (none = Record); the same view on another tab is still a move.
                    const tab = meTabOpening(address.tab, mayOpen('academy'));
                    if (activeViewRef.current === 'me' && meTabRef.current === tab) {
                        writeBack();
                        return;
                    }
                    applyingRef.current = true;
                    latestRef.current.openMe(tab);
                    return;
                }
                if (view === 'admin') {
                    // The entry names a console page (none = Home) and maybe one thing on it; a page this
                    // viewer cannot open now is refused like a view, and the entry goes back to the screen.
                    const page = gateRef.current !== null ? consoleAddressPage(address.page ?? 'home', address.pageFallbacks, gateRef.current) : null;
                    const item = address.item ?? null;
                    const tab = address.recordTab ?? 'record';
                    if (page === null) {
                        notice(toast, VIEW_NOTICE, 'It is outside what you can see.');
                        writeBack();
                        return;
                    }
                    if (address.consoleRetired) {
                        // An old page's entry is corrected to its new place in place (replaced, never pushed).
                        if (activeViewRef.current === 'admin' && consolePageRef.current === page && consoleItemRef.current === item) {
                            writeBack();
                            return;
                        }
                        latestRef.current.replaceConsole(page, item);
                        return;
                    }
                    if (activeViewRef.current === 'admin' && consolePageRef.current === page && consoleItemRef.current === item) {
                        // The same member's record on another tab is still a move (a tab is a navigation).
                        if (isConsoleRecordItem(page, item) && recordTabRef.current !== tab) {
                            applyingRef.current = true;
                            latestRef.current.setRecordTab(tab);
                            return;
                        }
                        writeBack();
                        return;
                    }
                    applyingRef.current = true;
                    latestRef.current.openConsole(page, item, tab);
                    return;
                }
                if (view === 'finances') {
                    // The entry names a Finances page (none = Treasury) and maybe a ledger entry; the same page and entry
                    // is nothing to apply.
                    const page = address.financePage ?? 'treasury';
                    const entry = address.entry ?? null;
                    const who = address.financeWho ?? null;
                    const search = address.financeSearch ?? null;
                    const statement = address.financeStatement ?? null;
                    if (activeViewRef.current === 'finances' && financePageRef.current === page && financeEntryRef.current === entry && financeWhoRef.current === who && financeSearchRef.current === search && financeStatementRef.current === statement) {
                        writeBack();
                        return;
                    }
                    applyingRef.current = true;
                    openFinancesRef.current(page, entry, who, search, statement);
                    return;
                }
                if (view === 'fleet') {
                    // The entry names a Fleet destination (none: the landing); the same one is nothing to apply.
                    const page = address.fleetPage ?? null;
                    const query = address.fleetQuery ?? {};
                    if (activeViewRef.current === 'fleet' && fleetHullRef.current === null && fleetDiagramRef.current === null && fleetPageRef.current === page && sameFleetQuery(fleetQueryRef.current, query)) {
                        writeBack();
                        return;
                    }
                    applyingRef.current = true;
                    openFleetRef.current(page, null, query);
                    return;
                }
                if (view === 'government') {
                    // The entry names a Government page (none: the Overview) and maybe a record; the same is nothing to apply.
                    const page = address.govPage ?? 'overview';
                    const record = address.govRecord ?? null;
                    const form = address.govForm ?? null;
                    const cur = govRef.current;
                    if (activeViewRef.current === 'government' && cur.page === page && sameGovernmentRecord(cur.record, record) && cur.form === form) {
                        writeBack();
                        return;
                    }
                    applyingRef.current = true;
                    openGovernmentRef.current(page, record, null, form);
                    return;
                }
                if (view === 'intel') {
                    // The entry names an Intelligence page (none: the Index) and the Index's filter; the same is nothing to apply.
                    const page = address.intelPage ?? 'index';
                    const has = address.intelHas ?? null;
                    const place = address.intelPlace ?? null;
                    const bulletinsTab = address.intelBulletinsTab ?? null;
                    const cur = intelRef.current;
                    if (activeViewRef.current === 'intel' && cur.subject === null && cur.page === page && cur.has === has && cur.place === place && cur.bulletinsTab === bulletinsTab) {
                        writeBack();
                        return;
                    }
                    applyingRef.current = true;
                    openIntelRef.current(page, { has, place, bulletinsTab, landing: address.intelPage === undefined });
                    return;
                }
                if (view === PEOPLE_OPS_VIEW) {
                    // A v15 case file the app opened is reopened while its record is still held (as v15's Back did); without
                    // one, its entry is the landing like any old address.
                    const held = heldHrCaseView(address.peopleOpsLegacy, heldCaseRef.current);
                    if (held !== null) {
                        if (activeViewRef.current === held) {
                            writeBack();
                            return;
                        }
                        applyingRef.current = true;
                        go(held);
                        return;
                    }
                    // The entry names a People Ops page and tab (none: the landing; an old `?view=hr` or case-file entry is
                    // the landing too, and the write it provokes replaces that entry); the same is nothing to apply.
                    const page = address.peopleOpsPage ?? null;
                    const tab = address.peopleOpsTab ?? null;
                    const cur = peopleOpsRef.current;
                    const unitTabNamed = address.peopleOpsUnitTab ?? 'overview';
                    if (activeViewRef.current === PEOPLE_OPS_VIEW && cur.page === page && cur.tab === tab && !peopleOpsCaseRef.current) {
                        // My unit on another of its unit's tabs is that tab.
                        if (isPeopleOpsMyUnit(page, tab) && unitTabRef.current !== unitTabNamed) {
                            applyingRef.current = true;
                            switchUnitTabRef.current(unitTabNamed);
                            return;
                        }
                        writeBack();
                        return;
                    }
                    applyingRef.current = true;
                    openPeopleOpsRef.current(page, { tab, unitTab: address.peopleOpsUnitTab });
                    return;
                }
                if (view === ACADEMY_VIEW) {
                    // The entry names an Academy page or record (none: the landing; an old tab word is its page, and the
                    // write it provokes replaces the entry); the same is nothing to apply.
                    const page = address.academyPage ?? null;
                    const record = address.academyRecord ?? null;
                    const cur = academyRef.current;
                    if (activeViewRef.current === ACADEMY_VIEW && cur.page === page && sameAcademyRecord(cur.record, record)) {
                        writeBack();
                        return;
                    }
                    applyingRef.current = true;
                    openAcademyRef.current(page, { record });
                    return;
                }
                if (view === MARKETPLACE_VIEW) {
                    // The entry names a Marketplace page or record (none: the landing; an old tab word is its page, and the
                    // write it provokes replaces the entry); the same is nothing to apply.
                    const page = address.marketplacePage ?? null;
                    const record = address.marketplaceRecord ?? null;
                    const cur = marketplaceRef.current;
                    if (activeViewRef.current === MARKETPLACE_VIEW && cur.page === page && sameMarketplaceRecord(cur.record, record)) {
                        writeBack();
                        return;
                    }
                    applyingRef.current = true;
                    openMarketplaceRef.current(page, { record });
                    return;
                }
                if (view === ALLIANCES_VIEW) {
                    // The entry names an Alliances page or record (none: the landing; a v15 tab word is its page, and the
                    // write it provokes replaces the entry); the same is nothing to apply.
                    const page = address.alliancePage ?? null;
                    const record = address.allianceRecord ?? null;
                    const cur = alliancesRef.current;
                    if (activeViewRef.current === ALLIANCES_VIEW && cur.page === page && sameAllianceRecord(cur.record, record)) {
                        writeBack();
                        return;
                    }
                    applyingRef.current = true;
                    openAlliancesRef.current(page, { record });
                    return;
                }
                if (view === 'quartermaster' || view === 'quartermaster-record') {
                    // The entry names the armoury's place or a Q-Record's member; the same one is nothing to apply.
                    const place = view === 'quartermaster' ? address.qmPlace ?? null : null;
                    const item = view === 'quartermaster' ? address.storeItem ?? null : null;
                    const holder = view === 'quartermaster-record' ? address.holder ?? null : null;
                    const cur = qmTargetRef.current;
                    if (activeViewRef.current === view && cur.place === place && cur.holder === holder && cur.item === item) {
                        writeBack();
                        return;
                    }
                    applyingRef.current = true;
                    openQuartermasterRef.current(view, { place, holder, item });
                    return;
                }
                if (view === 'warehouse' || view === 'blueprints-registry' || view === 'blueprints') {
                    // The entry names the item the Warehouse's Stock or the Registry is open on (11-22: the craft requests
                    // on one build); the same one is nothing to apply.
                    const item = address.storeItem ?? null;
                    if (activeViewRef.current === view && qmTargetRef.current.item === item) {
                        writeBack();
                        return;
                    }
                    applyingRef.current = true;
                    openStoreItemRef.current(view, item);
                    return;
                }
                if (view === ENTITY_VIEWS.page) {
                    // The entry names the Wiki's section (none: Home); the same section with no page open is nothing to apply.
                    const tab = address.wikiTab ?? 'home';
                    const cur = wikiRef.current;
                    if (activeViewRef.current === ENTITY_VIEWS.page && cur.page === null && cur.tab === tab) {
                        writeBack();
                        return;
                    }
                    applyingRef.current = true;
                    openWikiRef.current(tab);
                    return;
                }
                if (view === 'broadcasts') {
                    // The entry names Broadcasts' tab (none; the same tab, with no message open, is nothing to apply.
                    const tab = address.broadcastsTab ?? null;
                    if (activeViewRef.current === 'broadcasts' && broadcastsTabRef.current === tab && viewingEamRef.current === null) {
                        writeBack();
                        return;
                    }
                    applyingRef.current = true;
                    openBroadcastsRef.current(tab);
                    return;
                }
                if (view === 'operations') {
                    // v16 Events EB: the entry names Operations' tab (none: the board); the same tab is nothing to apply.
                    const tab = address.opsTab ?? null;
                    if (activeViewRef.current === 'operations' && opsTabRef.current === tab) {
                        writeBack();
                        return;
                    }
                    applyingRef.current = true;
                    openOperationsRef.current(tab);
                    return;
                }
                if (view === 'dispatch' || view === 'requests') {
                    // The entry names Dispatch's or Service requests' tab; the same tab is nothing to apply. A state tab
                    // this viewer has none of is not applied (the entry is put right), and history replayed onto the list
                    // lands on the tab its entry names, never the list's remembered way back (lib/requestsReturn.ts).
                    const stateTab = view === 'requests' ? requestsTabFor(address, gateRef.current) : null;
                    const tab = view === 'dispatch' ? address.dispatchTab ?? null : stateTab;
                    if (view === 'requests') replayReturn();
                    if (activeViewRef.current === view && tabbedRef.current[view] === tab) {
                        writeBack();
                        return;
                    }
                    applyingRef.current = true;
                    if (view === 'dispatch') openDispatchRef.current(address.dispatchTab ?? null);
                    else openRequestsRef.current(stateTab);
                    return;
                }
                if (view === 'roster') {
                    // The entry names the roster's tab and week; the same ones are nothing to apply.
                    const tab = address.rosterTab ?? null;
                    const week = address.rosterWeek ?? null;
                    const cur = rosterRef.current;
                    if (activeViewRef.current === 'roster' && cur.tab === tab && cur.week === week) {
                        writeBack();
                        return;
                    }
                    applyingRef.current = true;
                    openRosterRef.current(tab, week);
                    return;
                }
                if (view === WEEK_VIEW) {
                    // The entry names the scope, week and day; the same ones are nothing to apply.
                    const scope = address.weekScope ?? 'mine';
                    const offset = address.weekOffset ?? 0;
                    const day = address.weekDay ?? null;
                    const cur = weekRef.current;
                    if (activeViewRef.current === WEEK_VIEW && cur.scope === scope && cur.offset === offset && cur.day === day) {
                        writeBack();
                        return;
                    }
                    applyingRef.current = true;
                    openWeekRef.current(scope, offset, day);
                    return;
                }
                if (view === activeViewRef.current) {
                    // Nothing changes, so the sync effect will not run: correct the entry here.
                    writeBack();
                    return;
                }
                applyingRef.current = true;
                go(view);
                return;
            }

            const { kind, id } = address.entity;
            if (kind === 'member') {
                // The record already on screen changes no state, so the sync effect would never run
                // to settle `applyingRef`: correct the entry here instead (as for a view above).
                const target = memberAddressTarget(id, latestRef.current.selfId);
                const tab = address.recordTab ?? 'record';
                const onScreen = target !== null && (target.kind === 'self'
                    ? activeViewRef.current === 'me' && meTabRef.current === tab
                    : activeViewRef.current === 'member-record' && viewingIdRef.current === target.id && recordTabRef.current === tab);
                if (onScreen) {
                    writeBack();
                    return;
                }
                // The member on screen, on another tab; only the tab moves (a tab is a navigation).
                if (target !== null && target.kind === 'member' && activeViewRef.current === 'member-record' && viewingIdRef.current === target.id) {
                    applyingRef.current = true;
                    latestRef.current.setRecordTab(tab);
                    return;
                }
                applyingRef.current = true;
                if (!applyMemberRef.current(id, mayOpen, tab)) {
                    applyingRef.current = false;
                    writeBack();
                }
                return;
            }
            if (kind === 'operation') {
                const opTab = address.opTab ?? null;
                const onScreen = operationRef.current;
                const settleOnScreen = activeViewRef.current === OPERATION_SETTLE_VIEW;
                // Lane 7: between the operation's record and its Settle page, the same row moves page (no read).
                if (onScreen && operationIdRef.current === id && (settleOnScreen || activeViewRef.current === 'operation-detail') && settleOnScreen !== (address.opSettle === true)) {
                    applyingRef.current = true;
                    if (address.opSettle) latestRef.current.openSettle(onScreen);
                    else latestRef.current.viewOperationDetails(onScreen, opTab);
                    return;
                }
                if (settleOnScreen && address.opSettle && operationIdRef.current === id) {
                    writeBack();
                    return;
                }
                if (activeViewRef.current === 'operation-detail' && operationIdRef.current === id) {
                    // The operation on screen: only its tab may move (a tab is a navigation).
                    if (operationTabRef.current === opTab) {
                        writeBack();
                        return;
                    }
                    applyingRef.current = true;
                    latestRef.current.setOperationTab(opTab);
                    return;
                }
                if (!mayOpen(ENTITY_VIEWS.operation)) {
                    notice(toast, VIEW_NOTICE, 'It is outside what you can see.');
                    writeBack();
                    return;
                }
                const addressAtPop = addressRef.current;
                const stillWanted = () => seq === popSeqRef.current && addressRef.current === addressAtPop;
                void (async () => {
                    let row: unknown = null;
                    let failed = false;
                    try {
                        row = await readOperation(id, address.opSettle === true, {
                            mayHoldInvite: gateRef.current?.hasPermission('operations:manage') === true,
                            stillWanted,
                        });
                    } catch {
                        failed = true;
                    }
                    if (!stillWanted()) {
                        dropHandedRead(id);
                        return;
                    }
                    const isTheRow = !!row && typeof row === 'object' && (row as { id?: unknown }).id === id;
                    if (isTheRow && !failed) {
                        applyingRef.current = true;
                        if (address.opSettle) latestRef.current.openSettle(row as Parameters<typeof openSettle>[0]);
                        else latestRef.current.viewOperationDetails(row as Parameters<typeof viewOperationDetails>[0], opTab);
                        return;
                    }
                    notice(toast, OPERATION_NOTICE, failed
                        ? 'The server did not answer. Try the link again.'
                        : 'It may no longer exist, or it is outside what you can see.');
                    if (activeViewRef.current !== 'operations') {
                        applyingRef.current = true;
                        go('operations');
                    } else {
                        writeBack();
                    }
                })();
                return;
            }
            if (kind === 'subject') {
                // A subject's file on Intelligence (its tab rides with it); the same file on the same tab is nothing to apply.
                const tab = address.intelTab ?? null;
                const cur = intelRef.current;
                if (activeViewRef.current === 'intel' && cur.subject === id && cur.tab === tab) {
                    writeBack();
                    return;
                }
                if (!mayOpen(ENTITY_VIEWS.subject)) {
                    notice(toast, VIEW_NOTICE, 'It is outside what you can see.');
                    writeBack();
                    return;
                }
                applyingRef.current = true;
                openIntelRef.current('index', { subject: id, tab });
                return;
            }
            if (kind === 'case') {
                // The entry is the case (an old application-file entry reads as it); the same on screen is nothing to apply.
                if (activeViewRef.current === PEOPLE_OPS_VIEW && peopleOpsCaseRef.current === id) {
                    writeBack();
                    return;
                }
                if (gateRef.current === null || !canOpenPeopleOpsAddress(id, gateRef.current)) {
                    notice(toast, VIEW_NOTICE, 'It is outside what you can see.');
                    writeBack();
                    return;
                }
                applyingRef.current = true;
                openPeopleOpsRef.current(null, { caseId: id });
                return;
            }
            if (kind === 'page') {
                // A wiki page and the heading it scrolls to; the same page at the same heading is nothing to apply.
                const heading = address.wikiSection ?? null;
                const cur = wikiRef.current;
                if (activeViewRef.current === ENTITY_VIEWS.page && cur.page === id && cur.heading === heading) {
                    writeBack();
                    return;
                }
                if (!mayOpen(ENTITY_VIEWS.page)) {
                    notice(toast, VIEW_NOTICE, 'It is outside what you can see.');
                    writeBack();
                    return;
                }
                applyingRef.current = true;
                openWikiRef.current('home', { page: id, heading });
                return;
            }
            if (kind === 'event') {
                if (activeViewRef.current === ENTITY_VIEWS.event && eventIdRef.current === id) {
                    writeBack();
                    return;
                }
                if (!mayOpen(ENTITY_VIEWS.event)) {
                    notice(toast, VIEW_NOTICE, 'It is outside what you can see.');
                    writeBack();
                    return;
                }
                applyingRef.current = true;
                viewEventRef.current(id);
                return;
            }
            if (kind === 'unit') {
                const unit = Number(id);
                const tab = address.unitTab ?? 'overview';
                if (activeViewRef.current === 'unit-detail' && unitDetailRef.current === unit) {
                    // The same unit on another tab is that tab; the same tab is nothing to apply.
                    if (unitTabRef.current === tab) {
                        writeBack();
                        return;
                    }
                    applyingRef.current = true;
                    switchUnitTabRef.current(tab);
                    return;
                }
                if (!mayOpen(ENTITY_VIEWS.unit)) {
                    notice(toast, VIEW_NOTICE, 'It is outside what you can see.');
                    writeBack();
                    return;
                }
                applyingRef.current = true;
                viewUnitDetailRef.current(unit, tab);
                return;
            }
            if (kind === 'hull') {
                const hull = Number(id);
                if (activeViewRef.current === 'fleet' && fleetHullRef.current === hull) {
                    writeBack();
                    return;
                }
                if (!mayOpen(ENTITY_VIEWS.hull)) {
                    notice(toast, VIEW_NOTICE, 'It is outside what you can see.');
                    writeBack();
                    return;
                }
                applyingRef.current = true;
                openFleetRef.current(null, hull);
                return;
            }
            if (kind === 'diagram') {
                // The same diagram open is nothing to apply.
                if (activeViewRef.current === 'fleet' && fleetDiagramRef.current === id) {
                    writeBack();
                    return;
                }
                if (!mayOpen(ENTITY_VIEWS.diagram)) {
                    notice(toast, VIEW_NOTICE, 'It is outside what you can see.');
                    writeBack();
                    return;
                }
                applyingRef.current = true;
                openFleetDiagramRef.current(id);
                return;
            }
            if (kind === 'eam') {
                // Already on Broadcasts on this message: nothing changes, correct the entry here.
                if (activeViewRef.current === 'broadcasts' && viewingEamRef.current === id) {
                    writeBack();
                    return;
                }
                const gate = gateRef.current;
                if (gate === null) {
                    writeBack();
                    return;
                }
                const addressAtPop = addressRef.current;
                void openEamRef.current(id, gate, {
                    stillWanted: () => seq === popSeqRef.current && addressRef.current === addressAtPop,
                    // The navigation this entry asks for replaces the entry rather than pushing a new one.
                    beforeNavigate: () => { applyingRef.current = true; },
                }).then((outcome) => {
                    if (seq !== popSeqRef.current) return;
                    // The takeover, the card or a notice leaves the screen where it was: the entry is
                    // corrected to it (the bar never names a view the app is not on).
                    if (outcome !== 'broadcasts') writeBack();
                });
                return;
            }
            const addressAtPop = addressRef.current;
            const open = async () => {
                let row: unknown = null;
                let failed = false;
                try {
                    row = await readRequest(latestRef.current.readEntityNow, id);
                } catch {
                    failed = true;
                }
                // A newer popstate, an unmount, or the viewer's own navigation since the
                // fetch went out: this answer is stale and is dropped.
                if (seq !== popSeqRef.current || addressRef.current !== addressAtPop) {
                    dropHandedRequest(id);
                    return;
                }
                const isTheRow = !!row && typeof row === 'object' && (row as { id?: unknown }).id === id;
                if (isTheRow && !failed) {
                    applyingRef.current = true;
                    openRequest(row as Parameters<typeof openRequest>[0]);
                    return;
                }
                notice(toast, REQUEST_NOTICE, failed
                    ? 'The server did not answer. Try the link again.'
                    : 'It may no longer exist, or it is outside what you can see.');
                if (activeViewRef.current !== 'requests') {
                    applyingRef.current = true;
                    go('requests');
                } else {
                    writeBack();
                }
            };
            void open();
        };
        window.addEventListener('popstate', onPopState);
        return () => {
            window.removeEventListener('popstate', onPopState);
            popSeqRef.current += 1;
            endHistoryReplay();
        };
    }, [bootDone]);

    return null;
};

export default AddressableRecords;
