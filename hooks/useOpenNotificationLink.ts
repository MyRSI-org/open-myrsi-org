import { useCallback, useEffect, useMemo, useRef } from 'react';
import { useAuth } from '../contexts/AuthContext';
import { useDataField } from '../contexts/useDataField';
import { useGovernment } from '../contexts/GovernmentContext';
import { useNavActions } from '../contexts/useNavActions';
import { useNotification } from '../contexts/NotificationContext';
import { useOpenEam } from '../contexts/EamContext';
import apiService from '../services/apiService';
import { isClientTier } from '../lib/clientTier';
import { ACADEMY_VIEW, ALLIANCES_VIEW, ENTITY_VIEWS, MARKETPLACE_VIEW, PEOPLE_OPS_VIEW, WEEK_VIEW, isStoreItemView, memberAddressTarget, meTabOfRecord, meTabOpening, parseAddress, viewForLink, type MeTab } from '../lib/addressable';
import { isNotificationLink } from '../lib/notificationSpine';
import { RADIO_LINK } from '../lib/commsVoice';
import { requestHomeArrange } from '../lib/homeArrange';
import { canOpenView, type ViewGateContext } from '../lib/viewGates';
import { canOpenGovernmentAddress, canOpenPeopleOpsAddress, consoleAddressPage } from '../lib/navManifest';
import { landHelp } from '../lib/help/landing';
import { preloadView } from '../lib/screenPreload';
import { dropHandedRead, readOperationForAddress } from '../components/views/operations/addressRead';

/** What the bell says when a link points at a view the gate refuses, or a row the server will not hand back. */
export const LINK_REFUSED_MESSAGE = "That can't be opened from here. It may be outside what you can see.";
export const LINK_FAILED_MESSAGE = "That couldn't be opened. The server did not answer. Try the link again.";

/**
 * Opening a notification's link.
 *
 * A row's `link` is server-written text: a DashboardApp view key (`finances`) or a 1c address
 * (`?view=request-detail&request=<uuid>`, lib/addressable.ts). The old bell did
 * `setActiveView(n.link as any)` — ungated, so a row could land a member on chrome the Sidebar
 * would never show them. This hook is the one path from a link to a screen, and every branch
 * goes through the gate:
 *
 *  - a view key → `canOpenView` with the same context AddressableRecords builds (the
 *    Sidebar's own conditions, lib/viewGates.ts) → `setActiveView`, or a warning toast and no
 *    navigation; `me` opens the member's own surface on the tab named, Record by default; a
 *    bare `member-record` (no member named) is the same surface on Record, behind the `me`
 *    gate.
 *  - an address naming a `member` → the member's own id opens their own surface on Record
 *    behind the `me` gate (a Client has none); anyone else's opens `member-record` behind that
 *    view's gate. No pre-fetch: the record reads `personnel_record` itself, and the server's
 *    one 404 is said there.
 *  - an address naming a `request` → the permission-gated by-id fetcher
 *    (`apiService.getServiceRequest`, the server asserts org scope and read parity) → only the
 *    row asked for opens (`row.id === id`); null, a foreign row or a thrown fetch lands on the
 *    requests list with a toast, exactly as a deep link does at boot;
 *  - an address naming an `eam` (every emergency message's bell row: `?eam=<id>`, lib/eam.ts
 *    eamAddress) → the one EAM resolver (contexts/EamContext.tsx useOpenEam), the same path a
 *    followed link takes at boot: a live message not yet acknowledged is the takeover, a sender
 *    lands on OPERATE › Broadcasts behind that view's gate, anyone else gets the message card,
 *    the server's one 404 is said in words, and a Client is refused before anything is read.
 *  - `radio` (a move, an ask, an invite, an all-stations call — lib/commsVoice.ts RADIO_LINK) → the dock
 *    opens; it is not a view, so nothing navigates and no gate is asked (the dock lists only what the server
 *    gives this member, and a Client's own request net is theirs).
 *  - a Finances address → the Finances gate, then the page it names (`entry=` on the Ledger,
 *    `who=` on one member's money); the shell lands a page the viewer cannot open on their
 *    landing (My money for a member who cannot read the treasury).
 *  - a wiki page's address → the Wiki's gate, then the page at its heading; the page reads itself (its own one
 *    404).
 *  - an event's address (`?view=event-detail&event=<uuid>`, every event notice) → the Operations gate, then the event's
 *    page, which reads itself (its own one 404); an Operations address opens the tab it names (`&tab=events`);
 *  - an operation's address → the Operations gate, then the read an address opens it by (`readOperationForAddress`: the
 *    record's own `operation:get_details`, the by-id `operation_detail` only where a refusal could say something else),
 *    handed to the record as its first answer, its screen's code started beside the read: ONE read, as the service history's
 *    press opens it. Only the operation asked for opens, only while the opener is on screen and no later operation link was
 *    followed; a refusal lands on Operations with a toast, as before;
 *  - null → nothing (a row with no link is a plain notice).
 *
 * The gate is the client half of "UI follows auth" — never a security boundary; every subset
 * the target view fetches is gated on the server. Its job is to keep the chrome honest.
 */
export function useOpenNotificationLink(): (link: string | null) => void {
    const open = useOpenLinkSettled();
    return useCallback((link: string | null) => { void open(link); }, [open]);
}

/** The latest operation link followed, app-wide: an earlier one landing after it opens nothing. */
let operationPress = 0;

/**
 * The same opener, its answer settling once the link has landed or been refused (a press can show it is under way until then,
 * the service history's row). Every branch is the one above; nothing here gates differently.
 */
export function useOpenLinkSettled(): (link: string | null) => Promise<void> {
    const { setActiveView, viewRequestDetails, viewMemberProfile, openMe, viewOperationDetails, setIsRadioOpen, openConsole, openFinances, openGovernment, openIntel, openPeopleOps, openAcademy, openMarketplace, openAlliances, openRoster, openWiki, openFleet, openQuartermaster, openStoreItem, openOperations, viewEvent, openWeek } = useNavActions();
    const { addToast } = useNotification();
    const { currentUser, hasPermission } = useAuth();
    const orgMeta = useDataField('orgMeta');
    const { governmentsFeatureConfig } = useGovernment();
    const openEam = useOpenEam();

    const isClient = isClientTier(currentUser, orgMeta);
    const features = orgMeta?.features as ViewGateContext['features'];
    const governmentsEnabled = governmentsFeatureConfig?.enabled === true;
    const selfId = currentUser?.id ?? null;
    const gate = useMemo<ViewGateContext>(
        () => ({ hasPermission, isClient, features, governmentsEnabled }),
        [hasPermission, isClient, features, governmentsEnabled],
    );
    const aliveRef = useRef(true);
    useEffect(() => {
        aliveRef.current = true;
        return () => { aliveRef.current = false; };
    }, []);

    return useCallback(async (link: string | null): Promise<void> => {
        if (link === null) return;
        const refuse = (message: string) => addToast(message, null, '', { variant: 'warning' });
        if (!isNotificationLink(link)) {
            // The server nulls a malformed link at write time; a legacy row can still carry one.
            refuse(LINK_REFUSED_MESSAGE);
            return;
        }
        // A gated view key; `me` lands on its tab (the one the surface can show). A bare
        // `member-record` is your own record, gated as `me` (viewForLink).
        const go = (key: string, tab?: MeTab) => {
            const view = viewForLink(key);
            if (!canOpenView(view, gate)) {
                refuse(LINK_REFUSED_MESSAGE);
                return;
            }
            if (view === 'me') openMe(meTabOpening(tab, canOpenView('academy', gate)));
            else setActiveView(view);
        };

        if (link === RADIO_LINK) {
            setIsRadioOpen(true);
            return;
        }
        // What's coming or the changelog on the card the notice names (lib/help/landing.ts); any other link holds none.
        landHelp(link);
        if (!link.startsWith('?')) {
            go(link);
            return;
        }

        const address = parseAddress(link);
        if (!address.entity && address.view === RADIO_LINK) {
            setIsRadioOpen(true);
            return;
        }
        if (!address.entity) {
            // A console address opens on the page it names, behind the console's own gate.
            if (address.view === 'admin' && address.page !== undefined) {
                // An old page's link opens its new place (the first of them this viewer may open).
                const page = consoleAddressPage(address.page, address.pageFallbacks, gate);
                if (page === null) refuse(LINK_REFUSED_MESSAGE);
                else openConsole(page, address.item ?? null, address.recordTab ?? 'record');
                return;
            }
            // A Finances address opens the page it names (My money, the desk, one member's money), never the
            // Treasury by default; the shell lands a page the viewer cannot open on their landing.
            if (address.view === 'finances') {
                if (!canOpenView('finances', gate)) refuse(LINK_REFUSED_MESSAGE);
                else openFinances(address.financePage ?? 'treasury', address.entry ?? null, address.financeWho ?? null, undefined, address.financeStatement ?? null);
                return;
            }
            // A Government address opens the page and record it names (a bare `government` is the Overview, above); the
            // shell lands a page the viewer cannot open, and a record it cannot find, on its list. A case or a judgment
            // opens for any member who is not a Client (the case-only frame; the read decides).
            if (address.view === 'government') {
                if (!canOpenGovernmentAddress(address.govRecord, gate)) refuse(LINK_REFUSED_MESSAGE);
                else openGovernment(address.govPage ?? 'overview', address.govRecord ?? null);
                return;
            }
            // An Intelligence address opens the page and filter it names (an old `?view=warrants` is the Index on the
            // advisory filter); the shell lands a page the viewer cannot open, and drops a filter they cannot see.
            if (address.view === 'intel') {
                if (!canOpenView('intel', gate)) refuse(LINK_REFUSED_MESSAGE);
                else openIntel(address.intelPage ?? 'index', { has: address.intelHas ?? null, place: address.intelPlace ?? null, bulletinsTab: address.intelBulletinsTab ?? null, landing: address.intelPage === undefined });
                return;
            }
            // A People Ops address opens the page and tab it names (an old `?view=hr` or case-file view is the
            // landing); the shell lands a page the viewer cannot open on their landing.
            if (address.view === PEOPLE_OPS_VIEW) {
                if (!canOpenView(PEOPLE_OPS_VIEW, gate)) refuse(LINK_REFUSED_MESSAGE);
                else openPeopleOps(address.peopleOpsPage ?? null, { tab: address.peopleOpsTab ?? null });
                return;
            }
            // An Academy address opens the page or record it names (an old tab word is its page); the shell lands a page
            // the viewer cannot open on their landing.
            if (address.view === ACADEMY_VIEW) {
                if (!canOpenView(ACADEMY_VIEW, gate)) refuse(LINK_REFUSED_MESSAGE);
                else openAcademy(address.academyPage ?? null, { record: address.academyRecord ?? null });
                return;
            }
            // A Marketplace address opens the page or record it names (an old tab word is its page); the shell lands a page
            // the viewer cannot open on their landing.
            if (address.view === MARKETPLACE_VIEW) {
                if (!canOpenView(MARKETPLACE_VIEW, gate)) refuse(LINK_REFUSED_MESSAGE);
                else openMarketplace(address.marketplacePage ?? null, { record: address.marketplaceRecord ?? null });
                return;
            }
            // An Alliances address opens the page or record it names (an old tab word is its page); the shell lands a page
            // the viewer cannot open on their landing.
            if (address.view === ALLIANCES_VIEW) {
                if (!canOpenView(ALLIANCES_VIEW, gate)) refuse(LINK_REFUSED_MESSAGE);
                else openAlliances(address.alliancePage ?? null, { record: address.allianceRecord ?? null });
                return;
            }
            // A roster address (the watch gap notice) opens Personnel on the tab and week it names; the view lands a tab
            // the viewer may not open on the Roster.
            if (address.view === 'roster') {
                if (!canOpenView('roster', gate)) refuse(LINK_REFUSED_MESSAGE);
                else openRoster(address.rosterTab ?? null, address.rosterWeek ?? null);
                return;
            }
            // A store's address naming an item (a search's stock row, a blueprint's record) opens its page on that item,
            // behind the page's gate; the page finds it in its own gated read.
            if (isStoreItemView(address.view) && address.storeItem !== undefined) {
                if (!canOpenView(address.view, gate)) refuse(LINK_REFUSED_MESSAGE);
                else if (address.view === 'quartermaster') openQuartermaster('quartermaster', { place: address.qmPlace ?? null, item: address.storeItem });
                else openStoreItem(address.view, address.storeItem);
                return;
            }
            // A Fleet address opens the page and filter it names (a search's model row lands on Hulls filtered to it); the
            // Fleet shell lands a page the viewer cannot open on their landing.
            if (address.view === 'fleet') {
                if (!canOpenView('fleet', gate)) refuse(LINK_REFUSED_MESSAGE);
                else openFleet(address.fleetPage ?? null, null, address.fleetQuery);
                return;
            }
            // v16 Events EB: an Operations address opens the tab it names (`&tab=events`, the release notice's Open Events),
            // never the board by default.
            if (address.view === 'operations') {
                if (!canOpenView('operations', gate)) refuse(LINK_REFUSED_MESSAGE);
                else openOperations(address.opsTab ?? null);
                return;
            }
            // A week address opens the scope, week and day it names (none; Mine, this week, today).
            if (address.view === WEEK_VIEW) {
                if (!canOpenView(WEEK_VIEW, gate)) refuse(LINK_REFUSED_MESSAGE);
                else openWeek(address.weekScope ?? 'mine', address.weekOffset ?? 0, address.weekDay ?? null);
                return;
            }
            // An ask's answer (`?view=dashboard&arrange=1`) opens Arrange on the member home once.
            if (address.arrange && !gate.isClient) requestHomeArrange();
            // An address with no record in it is a view key in address clothing.
            if (address.view) go(address.view, address.tab);
            else refuse(LINK_REFUSED_MESSAGE);
            return;
        }

        const { kind, id } = address.entity;
        if (kind === 'hull') {
            // A hull opens its record on Fleet, behind its gate; the record reads itself (`fleet_hull`, its own one 404),
            // never the request fetch below.
            if (!canOpenView(ENTITY_VIEWS.hull, gate)) refuse(LINK_REFUSED_MESSAGE);
            else openFleet(null, Number(id));
            return;
        }
        if (kind === 'member') {
            const target = memberAddressTarget(id, selfId);
            if (!target) {
                refuse(LINK_REFUSED_MESSAGE);
                return;
            }
            if (target.kind === 'self') {
                go('me', meTabOfRecord(address.recordTab ?? 'record'));
                return;
            }
            if (!canOpenView('member-record', gate)) {
                refuse(LINK_REFUSED_MESSAGE);
                return;
            }
            viewMemberProfile(target.id, address.recordTab ?? 'record');
            return;
        }
        if (kind === 'subject') {
            // A subject's file opens on Intelligence, behind its gate; the file reads itself (its own one 404), never the
            // request fetch below.
            if (!canOpenView(ENTITY_VIEWS.subject, gate)) refuse(LINK_REFUSED_MESSAGE);
            else openIntel('index', { subject: id, tab: address.intelTab ?? null });
            return;
        }
        if (kind === 'case') {
            // A case opens its file on People Ops; the file reads itself (its own one 404). A member without People Ops opens
            // it too (the case-only frame: a sponsor's ask, a lead's transfer, canOpenPeopleOpsAddress).
            if (!canOpenPeopleOpsAddress(id, gate)) refuse(LINK_REFUSED_MESSAGE);
            else openPeopleOps(null, { caseId: id });
            return;
        }
        if (kind === 'page') {
            // A wiki page opens itself on the Wiki, behind its gate, at the heading named; the page reads itself
            // (`wiki_page`, its own one 404), never the request fetch below.
            if (!canOpenView(ENTITY_VIEWS.page, gate)) refuse(LINK_REFUSED_MESSAGE);
            else openWiki('home', { page: id, heading: address.wikiSection ?? null });
            return;
        }
        if (kind === 'eam') {
            // The EAM resolver gates, reads and says its own words (useOpenEam); never the request fetch.
            await openEam(id, gate);
            return;
        }
        if (kind === 'event') {
            // v16 Events EB: an event opens its page, behind the Operations gate; the page reads `event_detail` itself (its own
            // one 404), never the request fetch below.
            if (!canOpenView(ENTITY_VIEWS.event, gate)) refuse(LINK_REFUSED_MESSAGE);
            else viewEvent(id);
            return;
        }
        if (kind === 'operation') {
            // The Operations gate, then the read an address opens it by (addressRead.ts): the record's own
            // `operation:get_details`, handed to it as its first answer, the by-id `operation_detail` only where a refusal could
            // say something else (null for missing, foreign and hidden alike; the PIN stub, whose screen asks for the code). The
            // screen's code starts beside the read. Opens on the tab the notice names.
            if (!canOpenView(ENTITY_VIEWS.operation, gate)) {
                refuse(LINK_REFUSED_MESSAGE);
                return;
            }
            const press = ++operationPress;
            const stillWanted = () => aliveRef.current && operationPress === press;
            preloadView(ENTITY_VIEWS.operation);
            let row: unknown = null;
            let failed = false;
            try {
                row = await readOperationForAddress(id, { mayHoldInvite: gate.hasPermission('operations:manage'), stillWanted });
            } catch {
                failed = true;
            }
            const isTheRow = !failed && !!row && typeof row === 'object' && (row as { id?: unknown }).id === id;
            if (isTheRow && stillWanted()) {
                viewOperationDetails(row as Parameters<typeof viewOperationDetails>[0], address.opTab ?? null);
                return;
            }
            dropHandedRead(id);
            if (!stillWanted()) return;
            setActiveView('operations');
            refuse(failed ? LINK_FAILED_MESSAGE : LINK_REFUSED_MESSAGE);
            return;
        }

        let row: unknown = null;
        let failed = false;
        try {
            // One resolver per kind (lib/addressable.ts ENTITY_VIEWS); `member` and `eam` are handled above.
            row = await apiService.getServiceRequest(id);
        } catch {
            failed = true;
        }
        // Only the row we asked for opens: a truthy non-row (an error envelope, a different id)
        // must not become the selected request.
        const isTheRow = !failed && !!row && typeof row === 'object' && (row as { id?: unknown }).id === id;
        if (isTheRow) {
            viewRequestDetails(row as Parameters<typeof viewRequestDetails>[0]);
            return;
        }
        setActiveView('requests');
        refuse(failed ? LINK_FAILED_MESSAGE : LINK_REFUSED_MESSAGE);
    }, [addToast, gate, setActiveView, viewRequestDetails, viewMemberProfile, openMe, selfId, openEam, viewOperationDetails, setIsRadioOpen, openConsole, openFinances, openGovernment, openIntel, openPeopleOps, openAcademy, openMarketplace, openAlliances, openRoster, openWiki, openFleet, openQuartermaster, openStoreItem, openOperations, viewEvent, openWeek]);
}
