import React, { createContext, useState, useCallback, useRef, use, useMemo, useInsertionEffect } from 'react';
import {
    User,
    HydratedServiceRequest,
    OrganizationalUnit,
    Announcement,
    HydratedOperation,
    ExternalTool,
    JobPosting,
    HydratedHRApplication,
} from '../types';
import type { InterviewEdit } from '../lib/peopleOpsReads';
import { meTabOfRecord, type MeTab, type OpTab, type RecordTab, type UnitTab } from '../lib/addressable';
import type { ConsolePageId } from '../lib/adminConsole/pages';
import type { FinancePage } from '../lib/addressable';
import { FLEET_QUERY_PAGES, fleetQueryOn, sameFleetQuery, type FleetListQuery, type FleetPage } from '../lib/addressable';
import { governmentFormFits, governmentRecordPage, sameGovernmentRecord, type GovernmentForm, type GovernmentPage, type GovernmentRecord } from '../lib/addressable';
import { LEGACY_WARRANTS_VIEW, isIntelPlaceKey, type IntelBulletinsTab, type IntelHas, type IntelPage, type IntelSubjectTab } from '../lib/addressable';
import { LEGACY_CASE_FILE_VIEW, LEGACY_HR_VIEW, PEOPLE_OPS_VIEW, peopleOpsTabOf, type PeopleOpsPage } from '../lib/addressable';
import { isDispatchTab, type DispatchTab, type OpsTab, type RequestsTab, type RosterTab, type StoreItemView } from '../lib/addressable';
import type { BroadcastsTab } from '../lib/addressable';
import type { WeekScope } from '../lib/week/kinds';
import { ACADEMY_VIEW, academyRecordPage, sameAcademyRecord, type AcademyPage, type AcademyRecord } from '../lib/addressable';
import { MARKETPLACE_RECORD_PAGE, MARKETPLACE_VIEW, sameMarketplaceRecord, type MarketplacePage, type MarketplaceRecord } from '../lib/addressable';
import { ALLIANCE_RECORD_PAGE, ALLIANCES_VIEW, sameAllianceRecord, type AlliancePage, type AllianceRecord } from '../lib/addressable';
import type { AcademyAct, AllianceAct, FleetAct, GovernmentAct, IntelAct, MarketplaceAct, PeopleOpsAct } from '../lib/moduleNav';
import { ENTITY_VIEWS, type WikiTab } from '../lib/addressable';
import { inViewTransitionUpdate, withViewTransition } from '../lib/motion';
import { countPageChange } from '../lib/pageChangeCount';
import { opensOwnSurface, primePersonnelRecord, type RecordPlace } from '../hooks/personnelRecordPrime';
import { PAGE_READS, primePageReads, type PagePlace } from '../hooks/pagePrime';
import { preloadView } from '../lib/screenPreload';
import { NavigationActionsContext } from './navigationActionsContext';
import { ShellFlagsContext, type ShellFlags } from './shellFlagsContext';

/** An operation's alert, read back through operation:get_alert. `sentAt` is when it was sent: its window draws it, the queue is in its order. */
export interface OperationAlert { message: string; senderName?: string; operationId?: string; sentAt?: string }
export interface OperationAlertShown extends OperationAlert { key: number }
/** Alerts waiting behind the one on screen, at most (the relay's own queue, contexts/DataCoreContext.tsx). */
const OPERATION_ALERTS_WAITING_MAX = 20;
/** The alert in its place: by when it was sent among those waiting, never ahead of the one on screen. One with no time takes the end. */
function withOperationAlert(alerts: readonly OperationAlertShown[], alert: OperationAlertShown): readonly OperationAlertShown[] {
    const sent = Date.parse(alert.sentAt ?? '');
    let at = alerts.length;
    while (at > 1 && Date.parse(alerts[at - 1].sentAt ?? '') > sent) at -= 1;
    const next = [...alerts.slice(0, at), alert, ...alerts.slice(at)];
    // Past the cap the oldest one waiting leaves; the one on screen stays.
    return next.length > OPERATION_ALERTS_WAITING_MAX + 1 ? [next[0], ...next.slice(2)] : next;
}

/** A request the member files from Me › Requests (1c's sheet): a transfer or a clearance. */
export type MeRequestKind = 'transfer' | 'clearance';

/** The Hulls list with no filter set (one object, so an unchanged page keeps its identity). */
const NO_FLEET_QUERY: FleetListQuery = Object.freeze({});

/**
 * A view change: the app's one page transition (lib/motion.ts), with <main> named for its length. One asked from inside a
 * transition's update (a view that redirects as it mounts) is that transition's, not a press, and is not counted.
 */
const pageChange = (update: () => void): void =>
    withViewTransition(inViewTransitionUpdate() ? update : countPageChange(update), { kind: 'page' });
/** The Government records with a page of their own (crumbs-only PageBar): an election and a bill. */
// An office is a record page too; a bill, a motion and an order. A court case and a judgment too.
const hasOwnGovernmentPage = (record: GovernmentRecord | null): boolean => record != null;

/**
 * The tabs of the member's own surface. Learning renders only behind the Academy gate. The words
 * live with the address scheme (`?view=me&tab=<tab>`, lib/addressable.ts ME_TABS).
 */
export type { MeTab, RecordTab };

/** What an Intelligence move names beside its page (each optional; anything not named is cleared). */
export interface IntelOpen {
    readonly subject?: string | null;
    readonly tab?: IntelSubjectTab | null;
    readonly has?: IntelHas | null;
    /** The Index's place filter (a catalogue key, `place=`; By place's way in). Only with the Index, no subject and no `has`. */
    readonly place?: number | null;
    /** The Bulletins page's tab (`tab=advisories`); null or Bulletins is its first. Only with the Bulletins page, no subject. */
    readonly bulletinsTab?: IntelBulletinsTab | null;
    readonly act?: IntelAct | null;
    /**
     * The move names no page (the bare `?view=intel`: walking in, or an address or link that names none): the shell opens
     * the org's landing. Only with the Index and nothing else set; a named Index (its tab, ⌘K's row) is `page=index`.
     */
    readonly landing?: boolean;
}

/** The Bulletins tab a move lands on: Advisories only on the Bulletins page with no subject; anything else is the first. */
const bulletinsTabOf = (subject: string | null, page: IntelPage, tab: IntelBulletinsTab | null | undefined): 'advisories' | null =>
    subject === null && page === 'bulletins' && tab === 'advisories' ? 'advisories' : null;

/** What a People Ops move names beside its page (each optional; anything not named is cleared). */
export interface PeopleOpsOpen {
    readonly tab?: string | null;
    readonly act?: PeopleOpsAct | null;
    /** A case to open as the page's record (`&case=<uuid>`, ENTITY_VIEWS.case); none closes it. */
    readonly caseId?: string | null;
    /** On My unit (`page=openings&tab=my-unit`), the unit page's tab (`&utab=`); none is Overview. */
    readonly unitTab?: UnitTab;
}

/** What an Academy move names beside its page (each optional; anything not named is cleared). */
export interface AcademyOpen {
    /** A record to open (a course, a run, an enrolment, a training record); it sits on its kind's page. */
    readonly record?: AcademyRecord | null;
    readonly act?: AcademyAct | null;
}

/** What a Marketplace move names beside its page (each optional; anything not named is cleared). */
export interface MarketplaceOpen {
    /** A record to open (a listing, a contract); it sits on its kind's page. */
    readonly record?: MarketplaceRecord | null;
    readonly act?: MarketplaceAct | null;
}

/** What an Alliances move names beside its page (each optional; anything not named is cleared). */
export interface AlliancesOpen {
    /** A record to open (a partner and its band, an agreement, a request, a conversation); it sits on its kind's page. */
    readonly record?: AllianceRecord | null;
    readonly act?: AllianceAct | null;
}

/** What a Wiki move names beside its section (each optional; anything not named is cleared). */
export interface WikiOpen {
    /** A page to open (`?view=wiki&page=<uuid>`), the Wiki's record; it reads itself (one 404 for anything it may not show). */
    readonly page?: string | null;
    /** A heading of that page to scroll to (`&section=<heading id>`). Only with a page. */
    readonly heading?: string | null;
}

export interface NavigationContextType {
    activeView: string;
    /**
     * Go to a view. Always clears the record being viewed: a bare `member-record` therefore means
     * the member's own record, and only `viewMemberProfile` opens somebody else's.
     */
    setActiveView: (view: string) => void;
    /** The same move with the entry replaced, never pushed: a page tab reached by an arrow key, Home or End. */
    replaceActiveView: (view: string) => void;
    // The shell's own flags (the phone's drawer, the sidebar's fold, the radio dock, the OnlyCitizens overlay, the operation
    // alert on screen, the duty act in flight) are not in this value: they are `useShellFlags()`
    // (contexts/shellFlagsContext.ts), so flipping one never re-renders a reader of the place. Their setters are movers.
    setIsMobileSidebarOpen: (isOpen: boolean) => void;
    setIsSidebarCollapsed: (isCollapsed: boolean) => void;
    setIsRadioOpen: (isOpen: boolean) => void;
    setIsOnlyCitizensOpen: (isOpen: boolean) => void;
    /** An alert takes its place among those waiting (one never replaces one unread); null acknowledges the one on screen. */
    setOperationAlert: (alert: OperationAlert | null) => void;
    setIsTogglingDuty: (isToggling: boolean) => void;

    // Selected Items
    selectedRequest: HydratedServiceRequest | null; setSelectedRequest: (request: HydratedServiceRequest | null) => void;
    selectedOperation: HydratedOperation | null; setSelectedOperation: (operation: HydratedOperation | null) => void;
    selectedUser: User | null; setSelectedUser: (user: User | null) => void;
    selectedHRApplicant: HydratedHRApplication | null; setSelectedHRApplicant: (app: HydratedHRApplication | null) => void;

    editingUnit: OrganizationalUnit | undefined; setEditingUnit: (unit: OrganizationalUnit | undefined) => void;
    editingNotice: Announcement | undefined; setEditingNotice: (notice: Announcement | undefined) => void;
    editingExternalTool: ExternalTool | undefined; setEditingExternalTool: (tool: ExternalTool | undefined) => void;

    // HR Edit States
    editingJob: JobPosting | undefined; setEditingJob: (job: JobPosting | undefined) => void;
    editingInterview: InterviewEdit | undefined; setEditingInterview: (interview: InterviewEdit | undefined) => void;

    // Other State
    /**
     * The member whose record `member-record` shows. `viewingMemberId` is the fact;
     * `viewingMember` is the roster row it was opened from, when there was one (null for an
     * address or a notice, which carry the id alone). Both are null for the viewer's own record.
     */
    viewingMember: User | null;
    viewingMemberId: number | null;
    /**
     * The emergency message OPERATE › Broadcasts is opened on: set by `viewEam` (a link to one
     * EAM, the band's "Who didn't get it"), cleared by every plain navigation. The address bar
     * writes it as `?view=broadcasts&eam=<id>`.
     */
    viewingEamId: string | null;
    /** The tab the member's own surface (`me`) shows. */
    meTab: MeTab; setMeTab: (tab: MeTab) => void;
    /**
     * A request asked for from elsewhere (the record's header, People Ops' My transfers) opens Me › Requests with 1c's
     * sheet on that kind: ONE request flow (the v16 writers). Held until the Requests tab takes it.
     */
    meRequest: MeRequestKind | null;
    openMeRequest: (kind: MeRequestKind) => void;
    clearMeRequest: () => void;
    /**
     * The tab another member's record shows (`?view=member-record&member=<id>&tab=…`), and the console's record page
     * (`…&page=people.members&item=<id>&tab=…`). Overview is `record`. Every plain navigation, a new member and a
     * console move reset it to Overview. `setRecordTab` is a navigation (a history entry); `replaceRecordTab` is the
     * correction a record makes when the address named a tab it does not draw (the entry is replaced).
     */
    recordTab: RecordTab; setRecordTab: (tab: RecordTab) => void; replaceRecordTab: (tab: RecordTab) => void;
    /**
     * The Operations rework — the tab the open operation shows (`?view=operation-detail&operation=<id>&tab=…`).
     * Null means "the tab its status opens": the shell resolves it, and the address carries a tab only
     * once one was named or chosen. The shell's tabs call `setOperationTab`, and
     * each change is a history entry like any other navigation.
     */
    operationTab: OpTab | null; setOperationTab: (tab: OpTab | null) => void;
    /**
     * The same move as a correction (the address named a tab this status does not have, so another one is drawn): the
     * address bar's entry is REPLACED, never pushed, so Back does not return to the tab that was not shown.
     */
    replaceOperationTab: (tab: OpTab | null) => void;
    /**
     * The admin console's page and the one thing on it (`?view=admin&page=…&item=…`). Plain navigation
     * into the console (`setActiveView('admin')`) lands on Home with no item (the console opens on the
     * permission-shaped home); `openConsole` names a page. Whether the viewer may open it is the gate's
     * (lib/navManifest.ts canOpenConsolePage), checked by every caller that takes a page from outside —
     * the address bar, a link, ⌘K.
     */
    consolePage: ConsolePageId;
    consoleItem: string | null;
    openConsole: (page?: ConsolePageId, item?: string | null, recordTab?: RecordTab) => void;
    /**
     * The console's address follows what is DRAWN. Moves the console to (page, item) like `openConsole`, but as a
     * correction, never a navigation: the address bar's entry is REPLACED, not pushed (the page drew something
     * other than what the address named — a page the viewer can no longer open, an item the page does not draw,
     * the refusal), so Back never returns to the thing that was not shown.
     */
    replaceConsole: (page?: ConsolePageId, item?: string | null) => void;
    /**
     * Counts the corrections (`replaceConsole`, `replaceOperationTab`, `replaceRecordTab`). The address writer (components/layout/AddressableRecords.tsx) replaces the entry
     * for the render that carries a new count, in the same render as the page and item it corrected to.
     */
    consoleReplaceSeq: number;
    /**
     * The Finances page and the one ledger entry open on it (`?view=finances&page=ledger&entry=…`). Plain navigation
     * into Finances lands on the Treasury; `openFinances` names a page (a page change is the app's one page
     * transition; an entry on the same page swaps in place). The shell checks the viewer may open the page.
     */
    financePage: FinancePage;
    financeEntry: string | null;
    /** The member whose money the `member` page shows (`who=`), or null on every other page. */
    financeWho: number | null;
    /** The Ledger's search (`q=`), or null; only on the ledger page. Kept while an entry opens on it. */
    financeSearch: string | null;
    /** The treasury statement open on the Treasury (`statement=`), or null on every other page. */
    financeStatement: string | null;
    /** The Ledger's search changed: written to the address as a replace (a filter change is not a history entry). */
    setFinanceSearch: (q: string | null) => void;
    openFinances: (page?: FinancePage, entry?: string | null, who?: number | null, search?: string | null, statement?: string | null) => void;
    /** The same move as a correction (a page the viewer cannot open, an entry that is not there): the entry is replaced. */
    replaceFinances: (page?: FinancePage, entry?: string | null, who?: number | null) => void;
    /**
     * The Fleet destination (`?view=fleet&page=…`; null = the viewer's landing) and the hull whose record is open
     * (`?view=fleet&hull=<id>`, which wins over a page). `openFleet` names a destination or a hull; each change is the
     * app's one page transition. The Fleet shell checks the viewer may open it.
     */
    fleetPage: FleetPage | null;
    fleetHull: number | null;
    /** The Hulls list's filters (`state=`, `op=`, `p=` …); empty on every other page. */
    fleetQuery: FleetListQuery;
    openFleet: (page?: FleetPage | null, hull?: number | null, query?: FleetListQuery) => void;
    /**
     * The same move as a correction (a destination the viewer cannot open) or a filter changed on the list in place:
     * the entry is replaced, never pushed.
     */
    replaceFleet: (page?: FleetPage | null, hull?: number | null, query?: FleetListQuery) => void;
    /**
     * The drawn diagram whose record is open (`?view=fleet&diagram=<uuid>`, lower-case), which wins over a page as a
     * hull's does; `openFleet` closes it. `openFleetDiagram` is the app's one page transition, like `openFleet`.
     */
    fleetDiagram: string | null;
    openFleetDiagram: (id: string) => void;
    /** The same diagram read another way (lib/addressable.ts diagramKeyOf), in place: the entry is replaced, never pushed. */
    replaceFleetDiagram: (key: string) => void;
    /** A header flow ⌘K names on a Fleet page (New diagram), never in the address; the page runs it and clears it. */
    fleetAct: FleetAct | null;
    openFleetAct: (page: FleetPage, act: FleetAct) => void;
    clearFleetAct: () => void;
    /**
     * Quartermaster's targets: the armoury's place (`?view=quartermaster&place=<id>`) and the Q-Record's member
     * (`?view=quartermaster-record&holder=<id>`; null is your own). Plain navigation clears both. `openQuartermaster` names
     * a page and its target; another page is the app's one page transition, a new target on the same page swaps in place.
     */
    /**
     * The Government page (`?view=government&page=…`; the Overview by default) and the record open on it
     * (`&election=`, `&bill=`, `&motion=`, `&order=`, `&office=`). Plain navigation into Government opens the Overview
     * with nothing open; `openGovernment` names a page and a record (another page is the app's one page transition, a
     * record on the same page opens in place). The shell checks the viewer may open the page.
     */
    govPage: GovernmentPage;
    govRecord: GovernmentRecord | null;
    /** A header flow to open once the page is there (Refer a case), set by ⌘K, never in the address; the shell runs it and clears it. */
    govAct: GovernmentAct | null;
    /** A form open as its own page (form= in the address; Refer a case, Restructure, Enter judgment, Edit). */
    govForm: GovernmentForm | null;
    openGovernment: (page?: GovernmentPage, record?: GovernmentRecord | null, act?: GovernmentAct | null, form?: GovernmentForm | null) => void;
    /** The same move as a correction (an old tab word, a page the viewer cannot open, a record that is not there): replaced, never pushed. */
    replaceGovernment: (page?: GovernmentPage, record?: GovernmentRecord | null, form?: GovernmentForm | null) => void;
    clearGovAct: () => void;
    /**
     * The Intelligence page (`?view=intel&page=…`; the Index by default), the subject whose file is open
     * (`&subject=<uuid>&tab=…`, an id never a handle), the Index's saved filter (`has=advisory`), and a header flow to open
     * once the page is there (`intelAct`, set by ⌘K, never in the address; the shell runs it and clears it). Plain navigation
     * into Intelligence opens the Index with nothing set; the v15 key `warrants` opens the Index on the advisory filter.
     * `openIntel` names a page (another page is the app's one page transition); `replaceIntel` is the same move as a
     * correction or a filter change (the entry is replaced, never pushed). The shell checks the viewer may open the page.
     */
    intelPage: IntelPage;
    intelSubject: string | null;
    intelSubjectTab: IntelSubjectTab | null;
    intelHas: IntelHas | null;
    /** The Index's place filter (`place=`, a catalogue key), null: anywhere. Only with the Index, no subject and no `has`. */
    intelPlace: number | null;
    /** The Bulletins page's tab, `advisories` or null (Bulletins). Only with the Bulletins page and no subject. */
    intelBulletinsTab: 'advisories' | null;
    intelAct: IntelAct | null;
    /** No page was named (the bare address): the shell opens the org's landing, once; any move after it names its page. */
    intelLanding: boolean;
    openIntel: (page?: IntelPage, opts?: IntelOpen) => void;
    replaceIntel: (page?: IntelPage, opts?: IntelOpen) => void;
    clearIntelAct: () => void;
    /**
     * The People Ops page (`?view=people-ops&page=…`; null is the viewer's landing, which the shell names), its tab
     * (`&tab=…`; null is the page's first), and a header flow to open once the page is there (`peopleOpsAct`, set by ⌘K,
     * never in the address; the shell runs it and clears it). Walking in (the sidebar, a bare `hr` bell row, any v15
     * `setActiveView('hr')`) opens the landing with nothing set. `openPeopleOps` names a page (another page or tab is the
     * app's one page transition); `replacePeopleOps` is the same move as a correction (replaced, never pushed).
     */
    peopleOpsPage: PeopleOpsPage | null;
    peopleOpsTab: string | null;
    peopleOpsAct: PeopleOpsAct | null;
    /** The case open as People Ops' record (`?view=people-ops&case=<uuid>`), or null. Its file reads itself. */
    peopleOpsCase: string | null;
    openPeopleOps: (page?: PeopleOpsPage | null, opts?: PeopleOpsOpen) => void;
    replacePeopleOps: (page?: PeopleOpsPage | null, opts?: PeopleOpsOpen) => void;
    clearPeopleOpsAct: () => void;
    /**
     * The Academy page (`?view=academy&page=…`; null is the viewer's landing, which the shell names), the record open on it
     * (`&course=` / `&run=` / `&enrolment=` / `&member=`, null for none), and a header flow to open once the page is there
     * (`academyAct`, set by ⌘K, never in the address; the shell runs it and clears it). Walking in (the sidebar, a bare
     * `academy` bell row) opens the landing with nothing set. `openAcademy` names a page (another page or record is the app's
     * one page transition); `replaceAcademy` is the same move as a correction (replaced, never pushed).
     */
    academyPage: AcademyPage | null;
    academyRecord: AcademyRecord | null;
    academyAct: AcademyAct | null;
    openAcademy: (page?: AcademyPage | null, opts?: AcademyOpen) => void;
    replaceAcademy: (page?: AcademyPage | null, opts?: AcademyOpen) => void;
    clearAcademyAct: () => void;
    /**
     * The Marketplace page (`?view=marketplace&page=…`; null is the viewer's landing, which the shell names), the record open
     * on it (`&listing=` / `&contract=`, null for none), and a header flow to open once the page is there (`marketplaceAct`,
     * set by ⌘K, never in the address; the shell runs it and clears it). Walking in (the sidebar, a bare `marketplace` bell
     * row) opens the landing with nothing set. `openMarketplace` names a page (another page or record is the app's one page
     * transition); `replaceMarketplace` is the same move as a correction (replaced, never pushed).
     */
    marketplacePage: MarketplacePage | null;
    marketplaceRecord: MarketplaceRecord | null;
    marketplaceAct: MarketplaceAct | null;
    openMarketplace: (page?: MarketplacePage | null, opts?: MarketplaceOpen) => void;
    replaceMarketplace: (page?: MarketplacePage | null, opts?: MarketplaceOpen) => void;
    clearMarketplaceAct: () => void;
    /**
     * The Alliances page (`?view=alliances&page=…`; null is the viewer's landing, which the shell names), the record open on
     * it (`&partner=` with its `&band=`, `&sharing=`, `&request=`, `&conversation=`; null for none), and a flow to open once
     * the page is there (`allianceAct`, set by ⌘K, never in the address; the shell runs it and clears it). Walking in (the
     * sidebar, a bare `alliances` bell row) opens the landing with nothing set. `openAlliances` names a page (another page or
     * record is the app's one page transition); `replaceAlliances` is the same move as a correction (replaced, never pushed).
     */
    alliancePage: AlliancePage | null;
    allianceRecord: AllianceRecord | null;
    allianceAct: AllianceAct | null;
    openAlliances: (page?: AlliancePage | null, opts?: AlliancesOpen) => void;
    replaceAlliances: (page?: AlliancePage | null, opts?: AlliancesOpen) => void;
    clearAllianceAct: () => void;
    /**
     * The Wiki's section (`?view=wiki`, Home; `&tab=wanted`), the page open on it (`&page=<uuid>`, null for none) and the
     * heading that page scrolls to (`&section=<heading id>`). Walking in (the sidebar, a bare `wiki` bell row) opens Home
     * with nothing open. `openWiki` is a move (another page carries its title and cover across); `replaceWiki` the same as a
     * correction (replaced, never pushed). `wikiReopenSeq` counts the opens that leave the address as it is (the section or
     * page already open, asked again), so the Wiki closes what has no address of its own (New page, a partner's page, the
     * phone's tree sheet) on those too, as it does when the address changes.
     */
    wikiTab: WikiTab;
    wikiPageId: string | null;
    wikiHeading: string | null;
    wikiReopenSeq: number;
    openWiki: (tab?: WikiTab, opts?: WikiOpen) => void;
    replaceWiki: (tab?: WikiTab, opts?: WikiOpen) => void;
    qmPlace: number | null;
    qmHolder: number | null;
    openQuartermaster: (view: string, target?: { place?: number | null; holder?: number | null; item?: string | null }) => void;
    /**
     * The item a store's page opens on (lib/addressable.ts storeItemOf): the Warehouse's Stock on a commodity, the armoury
     * on an item across every place, the Blueprints Registry on one blueprint. Plain navigation clears it; `openStoreItem`
     * names a page and its item (null: the page as it is), swapping in place on the same page. `replaceStoreItem` is the
     * page's correction (an item its read does not hold): the same page and place, replaced, never pushed, and nothing off
     * that page.
     */
    storeItem: string | null;
    openStoreItem: (view: StoreItemView, item: string | null) => void;
    replaceStoreItem: (view: StoreItemView, item: string | null) => void;
    /**
     * Personnel's tab (`?view=roster&tab=cover|rota`; null: the Roster) and the week the Cover or the Rota shows
     * (`&week=<UTC day>`; null: this week). `openRoster` is a move (another tab mints an entry; a new week on the same
     * tab swaps in place); `replaceRoster` is a correction (a tab the viewer may not open), replaced, never pushed.
     */
    rosterTab: RosterTab | null;
    rosterWeek: string | null;
    openRoster: (tab?: RosterTab | null, week?: string | null) => void;
    replaceRoster: (tab?: RosterTab | null, week?: string | null) => void;
    /**
     * v16 Events EB — Operations' tab (`?view=operations&tab=events`; null: the board). `openOperations` is a move (another tab
     * mints an entry); walking into Operations from elsewhere opens the board.
     */
    opsTab: OpsTab | null;
    openOperations: (tab?: OpsTab | null) => void;
    /**
     * Broadcasts' tab (`?view=broadcasts&tab=notices`. `openBroadcasts` is a move; `replaceBroadcastsTab` a tab reached by
     * the keyboard (the entry swapped in place). A message opened (`viewEam`) is on the emergency messages; walking in from
     * elsewhere opens them.
     */
    broadcastsTab: BroadcastsTab | null;
    openBroadcasts: (tab?: BroadcastsTab | null) => void;
    replaceBroadcastsTab: (tab: BroadcastsTab | null) => void;
    /**
     * Dispatch's tab (`?view=dispatch&tab=mdt`; null: the CAD) and Service requests' state tab (`?view=requests&tab=
     * accepted`; null: Open). `openDispatch` / `openRequests` open the view on a tab (an address followed, Back and Forward);
     * the view's own tab switch is `switchDispatchTab` / `switchRequestsTab`, a history step; `replaceRequestsTab` is the
     * list's one correction on arrival (a return to the list, a tab this viewer has none of) and a state tab reached by an
     * arrow key, replaced, never pushed. Walking into either view from elsewhere opens its first tab.
     */
    dispatchTab: DispatchTab | null;
    openDispatch: (tab?: DispatchTab | null) => void;
    switchDispatchTab: (tab: DispatchTab | null) => void;
    requestsTab: RequestsTab | null;
    openRequests: (tab?: RequestsTab | null) => void;
    switchRequestsTab: (tab: RequestsTab | null) => void;
    replaceRequestsTab: (tab: RequestsTab | null) => void;
    /**
     * The scope (`&scope=unit|org`; Mine the bare view), the week as an offset from this one (`&week=`; 0 this week) and the
     * chosen day (`&day=YYYY-MM-DD`; today in this week, Monday in another). Walking in from another view opens Mine, this
     * week, today. `openWeek` is a move (it mints an entry); `replaceWeek` swaps the entry in place (a day picked on the
     * strip, a scope the viewer is not offered).
     */
    weekScope: WeekScope;
    weekOffset: number;
    weekDay: string | null;
    openWeek: (scope?: WeekScope, offset?: number, day?: string | null) => void;
    replaceWeek: (scope?: WeekScope, offset?: number, day?: string | null) => void;
    /** v16 Events EB — the event a page is open on (`?view=event-detail&event=<uuid>`); the page reads it itself (one 404). */
    selectedEventId: string | null;
    viewEvent: (eventId: string) => void;
    selectedDossierTarget: string | null; setSelectedDossierTarget: (targetId: string | null) => void;

    // Navigation Helpers
    /** Open a request's record; `origin` names the page it was opened from when that is not the Service requests list. */
    viewRequestDetails: (request: HydratedServiceRequest, origin?: RequestOrigin) => void;
    /** The record's first crumb while it was opened from an origin and is still on that request; null: Service requests (or My requests). */
    requestBackLabel: string | null;
    /** The member that first crumb names (a client opened from their record), so a report's picture draws it as a name. */
    requestBackMemberId: number | null;
    /** The record's way back (its first crumb, Esc, a delete): the origin it was opened from, else Service requests. */
    returnFromRequest: () => void;
    /** Open an operation, on a tab when one is named (else the tab its status opens). */
    viewOperationDetails: (operation: HydratedOperation, tab?: OpTab | null) => void;
    /**
     * The same move as a correction: the address bar's entry is REPLACED, never pushed, so Back does not return to the
     * page that was not shown.
     */
    replaceOperationDetails: (operation: HydratedOperation, tab?: OpTab | null) => void;
    /** Open an operation's Settle page (`?view=operation-settle&operation=<id>`), its debrief behind it. */
    openSettle: (operation: HydratedOperation) => void;
    /** Open a member's record: always sets the member (a row, or an id from an address). */
    viewMemberProfile: (user: User | number, tab?: RecordTab) => void;
    /** The member's own surface on a tab (the avatar menu's rows): always clears the member being viewed. */
    openMe: (tab?: MeTab) => void;
    /** OPERATE › Broadcasts on one emergency message (a uuid; the view's own gate decides what it shows). */
    viewEam: (eamId: string) => void;
    /** A unit's page, on Overview unless a tab is named (the tab rides the address, `tab=`). */
    viewUnitDetail: (unitId: number, tab?: UnitTab) => void;
    selectedUnitDetailId: number | null;
    /** The unit page's open tab; a tab pressed is a history step (AddressableRecords writes it). */
    unitTab: UnitTab;
    switchUnitTab: (tab: UnitTab) => void;
    /** A unit tab reached by an arrow key, Home or End swaps the entry in place (never a history step). */
    replaceUnitTab: (tab: UnitTab) => void;
    viewDossier: (targetId: string) => void;
}

/**
 * dispatch-3 (the first crumb is the way back): where a request's record was opened from, when it was not the Service
 * requests list (the console's incidents, Home's widgets, a client's record). Held in memory only, so a reload, a link
 * or the bell opens the record with Service requests as its way back.
 */
export interface RequestOrigin {
    /** The record's first crumb: the page it goes back to ("Dispatch", "Home", a client's name). */
    readonly label: string;
    /** The person the label names (a client's record), for the crumb's name mark. */
    readonly memberId?: number;
    /** Reopens that page when no history entry leads back to it; without it the view the record was opened from. */
    readonly reopen?: () => void;
}

/** The origin as held: which record it belongs to, the view it was on and the address it was opened at. */
interface HeldRequestOrigin extends RequestOrigin {
    readonly requestId: string;
    readonly view: string;
    readonly fromHref: string | null;
}

/** Every function on the surface is a mover; everything else is the place. */
type MoverKey<T> = { [K in keyof T]-?: T[K] extends (...args: never[]) => unknown ? K : never }[keyof T];
export type NavigationActions = Pick<NavigationContextType, MoverKey<NavigationContextType>>;

/** What the movers compare against: the committed place, read through a ref so each mover keeps one identity. */
interface Place {
    activeView: string;
    consolePage: ConsolePageId;
    financePage: FinancePage; financeWho: number | null;
    fleetPage: FleetPage | null; fleetHull: number | null; fleetQuery: FleetListQuery; fleetDiagram: string | null;
    govPage: GovernmentPage; govRecord: GovernmentRecord | null; govForm: GovernmentForm | null;
    intelPage: IntelPage; intelSubject: string | null; intelSubjectTab: IntelSubjectTab | null; intelHas: IntelHas | null; intelPlace: number | null; intelBulletinsTab: 'advisories' | null;
    peopleOpsPage: PeopleOpsPage | null; peopleOpsTab: string | null; peopleOpsCase: string | null;
    academyPage: AcademyPage | null; academyRecord: AcademyRecord | null;
    marketplacePage: MarketplacePage | null; marketplaceRecord: MarketplaceRecord | null;
    alliancePage: AlliancePage | null; allianceRecord: AllianceRecord | null;
    wikiTab: WikiTab; wikiPageId: string | null; wikiHeading: string | null;
}

const NavigationContext = createContext<NavigationContextType | null>(null);

export const NavigationProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
    const [activeViewState, setActiveViewState] = useState('dashboard');
    const [isMobileSidebarOpen, setIsMobileSidebarOpen] = useState(false);
    const [isSidebarCollapsed, setIsSidebarCollapsed] = useState(false);
    // globalSearchQuery moved to SearchContext — per-keystroke updates no longer
    // re-render every useNavigation() consumer.
    const [isTogglingDuty, setIsTogglingDuty] = useState(false);
    const [operationAlerts, setOperationAlerts] = useState<readonly OperationAlertShown[]>([]);
    const alertKeyRef = useRef(0);
    const setOperationAlert = useCallback((alert: OperationAlert | null) => {
        if (alert === null) { setOperationAlerts((waiting) => waiting.slice(1)); return; }
        const shown: OperationAlertShown = { ...alert, key: ++alertKeyRef.current };
        setOperationAlerts((alerts) => withOperationAlert(alerts, shown));
    }, []);
    const operationAlert = operationAlerts[0] ?? null;

    // Radio State
    const [isRadioOpen, setIsRadioOpen] = useState(false);

    // Easter-egg: OnlyCitizens overlay
    const [isOnlyCitizensOpen, setIsOnlyCitizensOpen] = useState(false);

    // Selected Data
    const [selectedRequest, setSelectedRequest] = useState<HydratedServiceRequest | null>(null);
    const [requestOrigin, setRequestOrigin] = useState<HeldRequestOrigin | null>(null);
    const [selectedOperation, setSelectedOperation] = useState<HydratedOperation | null>(null);
    const [selectedUser, setSelectedUser] = useState<User | null>(null);
    const [selectedHRApplicant, setSelectedHRApplicant] = useState<HydratedHRApplication | null>(null);

    const [editingUnit, setEditingUnit] = useState<OrganizationalUnit | undefined>(undefined);
    const [editingNotice, setEditingNotice] = useState<Announcement | undefined>(undefined);
    const [editingExternalTool, setEditingExternalTool] = useState<ExternalTool | undefined>(undefined);

    // HR Edit Data
    const [editingJob, setEditingJob] = useState<JobPosting | undefined>(undefined);
    const [editingInterview, setEditingInterview] = useState<InterviewEdit | undefined>(undefined);

    const [viewingMember, setViewingMember] = useState<User | null>(null);
    const [viewingMemberId, setViewingMemberId] = useState<number | null>(null);
    const [viewingEamId, setViewingEamId] = useState<string | null>(null);
    const [meTab, setMeTab] = useState<MeTab>('record');
    const [meRequest, setMeRequest] = useState<MeRequestKind | null>(null);
    const clearMeRequest = useCallback(() => setMeRequest(null), []);
    const [recordTab, setRecordTab] = useState<RecordTab>('record');
    const [operationTab, setOperationTab] = useState<OpTab | null>(null);
    const [consolePage, setConsolePage] = useState<ConsolePageId>('home');
    const [consoleItem, setConsoleItem] = useState<string | null>(null);
    const [consoleReplaceSeq, setConsoleReplaceSeq] = useState(0);
    const [financePage, setFinancePage] = useState<FinancePage>('treasury');
    const [financeEntry, setFinanceEntry] = useState<string | null>(null);
    const [financeWho, setFinanceWho] = useState<number | null>(null);
    const [financeStatement, setFinanceStatement] = useState<string | null>(null);
    const [financeSearchState, setFinanceSearchState] = useState<string | null>(null);
    const [fleetPage, setFleetPage] = useState<FleetPage | null>(null);
    const [fleetHull, setFleetHull] = useState<number | null>(null);
    const [fleetQuery, setFleetQuery] = useState<FleetListQuery>(NO_FLEET_QUERY);
    const [fleetDiagram, setFleetDiagram] = useState<string | null>(null);
    const [fleetAct, setFleetAct] = useState<FleetAct | null>(null);
    const [govPage, setGovPage] = useState<GovernmentPage>('overview');
    const [govRecord, setGovRecord] = useState<GovernmentRecord | null>(null);
    const [govAct, setGovAct] = useState<GovernmentAct | null>(null);
    const [govForm, setGovForm] = useState<GovernmentForm | null>(null);
    const [intelPage, setIntelPage] = useState<IntelPage>('index');
    const [intelSubject, setIntelSubject] = useState<string | null>(null);
    const [intelSubjectTab, setIntelSubjectTab] = useState<IntelSubjectTab | null>(null);
    const [intelHas, setIntelHas] = useState<IntelHas | null>(null);
    const [intelPlace, setIntelPlace] = useState<number | null>(null);
    const [intelBulletinsTab, setIntelBulletinsTab] = useState<'advisories' | null>(null);
    const [intelAct, setIntelAct] = useState<IntelAct | null>(null);
    const [intelLanding, setIntelLanding] = useState(true);
    const [peopleOpsPage, setPeopleOpsPage] = useState<PeopleOpsPage | null>(null);
    const [peopleOpsTab, setPeopleOpsTab] = useState<string | null>(null);
    const [peopleOpsAct, setPeopleOpsAct] = useState<PeopleOpsAct | null>(null);
    const [peopleOpsCase, setPeopleOpsCase] = useState<string | null>(null);
    // A unit page's open tab, the org chart's unit page's and HR's My unit's (each opener names it; none is Overview).
    const [unitTab, setUnitTab] = useState<UnitTab>('overview');
    const [academyPage, setAcademyPage] = useState<AcademyPage | null>(null);
    const [academyRecord, setAcademyRecord] = useState<AcademyRecord | null>(null);
    const [academyAct, setAcademyAct] = useState<AcademyAct | null>(null);
    const [marketplacePage, setMarketplacePage] = useState<MarketplacePage | null>(null);
    const [marketplaceRecord, setMarketplaceRecord] = useState<MarketplaceRecord | null>(null);
    const [marketplaceAct, setMarketplaceAct] = useState<MarketplaceAct | null>(null);
    const [alliancePage, setAlliancePage] = useState<AlliancePage | null>(null);
    const [allianceRecord, setAllianceRecord] = useState<AllianceRecord | null>(null);
    const [allianceAct, setAllianceAct] = useState<AllianceAct | null>(null);
    const [wikiTab, setWikiTab] = useState<WikiTab>('home');
    const [wikiPageId, setWikiPageId] = useState<string | null>(null);
    const [wikiHeading, setWikiHeading] = useState<string | null>(null);
    const [wikiReopenSeq, setWikiReopenSeq] = useState(0);
    const [qmPlace, setQmPlace] = useState<number | null>(null);
    const [qmHolder, setQmHolder] = useState<number | null>(null);
    const [storeItem, setStoreItem] = useState<string | null>(null);
    const [rosterTab, setRosterTab] = useState<RosterTab | null>(null);
    const [rosterWeek, setRosterWeek] = useState<string | null>(null);
    const [opsTab, setOpsTab] = useState<OpsTab | null>(null);
    const [broadcastsTab, setBroadcastsTab] = useState<BroadcastsTab | null>(null);
    const [dispatchTab, setDispatchTab] = useState<DispatchTab | null>(null);
    const [requestsTab, setRequestsTab] = useState<RequestsTab | null>(null);
    const [weekScope, setWeekScope] = useState<WeekScope>('mine');
    const [weekOffset, setWeekOffset] = useState(0);
    const [weekDay, setWeekDay] = useState<string | null>(null);
    const [selectedEventId, setSelectedEventId] = useState<string | null>(null);
    const [selectedDossierTarget, setSelectedDossierTarget] = useState<string | null>(null);

    // The movers read the place a commit left, never a render's closure, so the actions value is one object for the
    // tree's life. Written in the commit's first phase, before any layout or passive effect can move.
    const place: Place = {
        activeView: activeViewState, consolePage, financePage, financeWho,
        fleetPage, fleetHull, fleetQuery, fleetDiagram, govPage, govRecord, govForm,
        intelPage, intelSubject, intelSubjectTab, intelHas, intelPlace, intelBulletinsTab, peopleOpsPage, peopleOpsTab, peopleOpsCase,
        academyPage, academyRecord, marketplacePage, marketplaceRecord, alliancePage, allianceRecord,
        wikiTab, wikiPageId, wikiHeading,
    };
    const placeRef = useRef(place);
    useInsertionEffect(() => { placeRef.current = place; });

    // Every plain navigation drops the record being viewed (the viewingMember bug). Before this, a
    // member opened from the roster stayed set, so the avatar's "My service record" and the duty
    // notice's `member-record` link rendered THAT member's record under a "my" label. The emergency
    // message Broadcasts was opened on goes the same way.
    //
    // ONE page transition (v16 dashboard shell): every view change below runs through lib/motion.ts
    // withViewTransition, so <main> (`main-view`) cross-fades with a rise wherever the change came from: the
    // sidebar, a row, the avatar menu, ⌘K, a notification, the address bar. Each public mover wraps ALL of its
    // state writes in one transition (`pageChange`), so the new page renders with its record in the same frame. The `*Now`
    // writers are the unwrapped bodies; only these movers call them.
    const setActiveViewNow = useCallback((requested: string) => {
        // The v15 Caution Notes key is the Intelligence Index on the advisory filter (lib/addressable.ts): the old key
        // never becomes the view, so nothing mints an address for it.
        const advisories = requested === LEGACY_WARRANTS_VIEW;
        // The v15 HR hub key is People Ops' landing; like `warrants`, the old key never becomes the view.
        const view = advisories ? 'intel' : requested === LEGACY_HR_VIEW ? PEOPLE_OPS_VIEW : requested;
        setViewingMember(null);
        setViewingMemberId(null);
        setViewingEamId(null);
        // A bare `member-record` (the duty notice's link, an old bookmark) is the member's own
        // record, on its Record tab whatever tab the me surface was last left on.
        if (view === 'member-record') setMeTab('record');
        setRecordTab('record');
        // Walking into the console (the sidebar, the avatar menu, ⌘K's destination row) opens Home.
        if (view === 'admin') {
            setConsolePage('home');
            setConsoleItem(null);
        }
        // Walking into Finances (the sidebar, ⌘K) opens the Treasury.
        if (view === 'finances') {
            setFinancePage('treasury');
            setFinanceEntry(null);
            setFinanceWho(null);
            setFinanceSearchState(null);
            setFinanceStatement(null);
        }
        // Walking into Fleet (the sidebar, ⌘K) opens the viewer's landing.
        if (view === 'fleet') {
            setFleetPage(null);
            setFleetHull(null);
            setFleetQuery(NO_FLEET_QUERY);
            setFleetDiagram(null);
            setFleetAct(null);
        }
        // Walking into Government (the sidebar, a bare `government` notice link) opens the Overview, nothing open.
        if (view === 'government') {
            setGovPage('overview');
            setGovRecord(null);
            setGovForm(null);
        }
        // Walking into Intelligence (the sidebar, a bare `intel` bell row) opens the Index with nothing set; the old Caution
        // Notes key opens it on the advisory filter. A dossier opened earlier by handle is not reopened (viewDossier names
        // its target after this).
        if (view === 'intel') {
            setIntelPage('index');
            setIntelSubject(null);
            setIntelSubjectTab(null);
            setIntelHas(advisories ? 'advisory' : null);
            setIntelPlace(null);
            setIntelBulletinsTab(null);
            setIntelLanding(!advisories);
            setIntelAct(null);
            setSelectedDossierTarget(null);
        }
        // Walking into People Ops opens the viewer's landing with nothing set.
        if (view === PEOPLE_OPS_VIEW) {
            setPeopleOpsPage(null);
            setPeopleOpsTab(null);
            setPeopleOpsAct(null);
            setPeopleOpsCase(null);
        }
        // The retired application file's key redirects (LegacyCaseRedirect); walked into, it names no case, so the redirect
        // lands on People Ops' landing rather than on whichever case was open before.
        if (view === LEGACY_CASE_FILE_VIEW) setPeopleOpsCase(null);
        // Walking into the Academy opens the viewer's landing with nothing set.
        if (view === ACADEMY_VIEW) {
            setAcademyPage(null);
            setAcademyRecord(null);
            setAcademyAct(null);
        }
        // Walking into the Marketplace opens the viewer's landing with nothing set.
        if (view === MARKETPLACE_VIEW) {
            setMarketplacePage(null);
            setMarketplaceRecord(null);
            setMarketplaceAct(null);
        }
        // Walking into Alliances opens the viewer's landing with nothing set.
        if (view === ALLIANCES_VIEW) {
            setAlliancePage(null);
            setAllianceRecord(null);
            setAllianceAct(null);
        }
        // Walking into the Wiki opens Home with nothing open.
        if (view === ENTITY_VIEWS.page) {
            setWikiTab('home');
            setWikiPageId(null);
            setWikiHeading(null);
        }
        // Walking into Quartermaster opens the armoury's remembered place and your own Q-Record.
        setQmPlace(null);
        setQmHolder(null);
        // Walking into a store opens its page as it is, on no item.
        setStoreItem(null);
        // Walking into Personnel opens the Roster, this week.
        setRosterTab(null);
        setRosterWeek(null);
        // v16 Events EB: walking into Operations opens the board.
        setOpsTab(null);
        // Walking into Broadcasts opens the emergency messages.
        setBroadcastsTab(null);
        // Walking into Dispatch opens the CAD, into Service requests Open (a return to the list lands where it was).
        setDispatchTab(null);
        setRequestsTab(null);
        // Walking into the week opens Mine, this week, today.
        setWeekScope('mine');
        setWeekOffset(0);
        setWeekDay(null);
        setActiveViewState(view);
    }, []);
    // A navigation into a module page starts that page's mount reads (and its code) with the call, for a viewer the page reads
    // for (hooks/pagePrime.ts); the page takes them as it mounts.
    const primePage = useCallback((view: string, place?: PagePlace) => {
        const from = placeRef.current.activeView;
        if (from === view || !Object.hasOwn(PAGE_READS, view)) return;
        primePageReads(from, view, place);
        preloadView(view);
    }, []);
    const setActiveView = useCallback((view: string) => {
        // Walking in opens the bare page (Government: the Overview, nothing open).
        primePage(view, { govOverview: true });
        pageChange(() => setActiveViewNow(view));
    }, [setActiveViewNow, primePage]);
    const replaceActiveView = useCallback((view: string) => {
        setActiveViewNow(view);
        setConsoleReplaceSeq((n) => n + 1);
    }, [setActiveViewNow]);

    const openConsoleNow = useCallback((page: ConsolePageId = 'home', item: string | null = null, tab: RecordTab = 'record') => {
        setViewingMember(null);
        setViewingMemberId(null);
        setViewingEamId(null);
        setConsolePage(page);
        setConsoleItem(item);
        // The record page's tab rides with the member (another member, another page.
        setRecordTab(tab);
        setActiveViewState('admin');
    }, []);
    // Another console page (or walking in) is a page change; one thing on the same page swaps in place.
    const openConsole = useCallback((page: ConsolePageId = 'home', item: string | null = null, tab: RecordTab = 'record') => {
        const p = placeRef.current;
        if (p.activeView === 'admin' && page === p.consolePage) openConsoleNow(page, item, tab);
        else pageChange(() => openConsoleNow(page, item, tab));
    }, [openConsoleNow]);

    // Another Finances page (or walking in) is a page change; one member's money (`member`) names the member;
    // another member is another page. The Ledger's search rides with the ledger page; `undefined` keeps it (an entry
    // opening in place, a correction), anything else sets it, and every other page drops it.
    const openFinancesNow = useCallback((page: FinancePage = 'treasury', entry: string | null = null, who: number | null = null, search?: string | null, statement: string | null = null) => {
        setViewingMember(null);
        setViewingMemberId(null);
        setViewingEamId(null);
        setFinancePage(page);
        setFinanceEntry(page === 'ledger' ? entry : null);
        setFinanceWho(page === 'member' ? who : null);
        setFinanceSearchState((was) => (page !== 'ledger' ? null : search === undefined ? was : search));
        setFinanceStatement(page === 'treasury' ? statement : null);
        setActiveViewState('finances');
    }, []);
    const openFinances = useCallback((page: FinancePage = 'treasury', entry: string | null = null, who: number | null = null, search?: string | null, statement: string | null = null) => {
        primePage('finances');
        const p = placeRef.current;
        if (p.activeView === 'finances' && page === p.financePage && (page !== 'member' || who === p.financeWho)) openFinancesNow(page, entry, who, search, statement);
        else pageChange(() => openFinancesNow(page, entry, who, search === undefined ? null : search, statement));
    }, [openFinancesNow, primePage]);
    // A search typed on the Ledger: the address is replaced, never pushed (one Back leaves the Ledger, not each letter).
    const setFinanceSearch = useCallback((q: string | null) => {
        setFinanceSearchState(q);
        setConsoleReplaceSeq((n) => n + 1);
    }, []);
    // A correction rides the console's replace count: the address writer replaces the entry for the render that carries it.
    const replaceFinances = useCallback((page: FinancePage = 'treasury', entry: string | null = null, who: number | null = null) => {
        openFinancesNow(page, entry, who);
        setConsoleReplaceSeq((n) => n + 1);
    }, [openFinancesNow]);

    // A Fleet destination or a hull's record. Bookings its filters and Setup its tab; any other page carries none.
    const openFleetNow = useCallback((page: FleetPage | null = null, hull: number | null = null, query: FleetListQuery = NO_FLEET_QUERY) => {
        setViewingMember(null);
        setViewingMemberId(null);
        setViewingEamId(null);
        setFleetHull(hull);
        setFleetDiagram(null);
        setFleetPage(hull !== null ? null : page);
        const kept = hull === null && page !== null && FLEET_QUERY_PAGES.includes(page) ? fleetQueryOn(page, query) : NO_FLEET_QUERY;
        setFleetQuery(Object.keys(kept).length > 0 ? kept : NO_FLEET_QUERY);
        setActiveViewState('fleet');
    }, []);
    const openFleet = useCallback((page: FleetPage | null = null, hull: number | null = null, query: FleetListQuery = NO_FLEET_QUERY) => {
        const p = placeRef.current;
        if (p.activeView === 'fleet' && p.fleetDiagram === null && page === p.fleetPage && hull === p.fleetHull) {
            // The same page with other filters changes in place; the same address is no move at all.
            if (!sameFleetQuery(query, p.fleetQuery)) openFleetNow(page, hull, query);
            return;
        }
        pageChange(() => openFleetNow(page, hull, query));
    }, [openFleetNow]);
    // A diagram's record (a uuid, lower-case); the same one open is no move at all.
    const openFleetDiagram = useCallback((id: string) => {
        const diagram = id.toLowerCase();
        const p = placeRef.current;
        if (p.activeView === 'fleet' && p.fleetDiagram === diagram) return;
        pageChange(() => {
            setViewingMember(null);
            setViewingMemberId(null);
            setViewingEamId(null);
            setFleetHull(null);
            setFleetPage(null);
            setFleetQuery(NO_FLEET_QUERY);
            setFleetDiagram(diagram);
            setActiveViewState('fleet');
        });
    }, []);
    const replaceFleet = useCallback((page: FleetPage | null = null, hull: number | null = null, query: FleetListQuery = NO_FLEET_QUERY) => {
        openFleetNow(page, hull, query);
        setConsoleReplaceSeq((n) => n + 1);
    }, [openFleetNow]);
    // The open diagram read another way (its reading), in place; the address writer replaces the entry.
    const replaceFleetDiagram = useCallback((key: string) => {
        setFleetDiagram(key.toLowerCase());
        setConsoleReplaceSeq((n) => n + 1);
    }, []);
    // ⌘K's New diagram: the page, then the flow once it is there (the page clears it).
    const openFleetAct = useCallback((page: FleetPage, act: FleetAct) => {
        setFleetAct(act);
        openFleet(page);
    }, [openFleet]);
    const clearFleetAct = useCallback(() => setFleetAct(null), []);

    // A Quartermaster page and its target (a place, a member). Another page is a page change; a new target on the
    // same page swaps in place.
    const openQuartermasterNow = useCallback((view: string, target: { place?: number | null; holder?: number | null; item?: string | null } = {}) => {
        setViewingMember(null);
        setViewingMemberId(null);
        setViewingEamId(null);
        setQmPlace(view === 'quartermaster' ? target.place ?? null : null);
        setQmHolder(view === 'quartermaster-record' ? target.holder ?? null : null);
        setStoreItem(view === 'quartermaster' ? target.item ?? null : null);
        setActiveViewState(view);
    }, []);
    const openQuartermaster = useCallback((view: string, target: { place?: number | null; holder?: number | null; item?: string | null } = {}) => {
        if (placeRef.current.activeView === view) openQuartermasterNow(view, target);
        else pageChange(() => openQuartermasterNow(view, target));
    }, [openQuartermasterNow]);
    // A store's page on one item (the armoury's goes through openQuartermaster, which also holds its place).
    const openStoreItem = useCallback((view: StoreItemView, item: string | null) => {
        if (view === 'quartermaster') { openQuartermaster(view, { item }); return; }
        const now = () => {
            setViewingMember(null);
            setViewingMemberId(null);
            setViewingEamId(null);
            setQmPlace(null);
            setQmHolder(null);
            setStoreItem(item);
            setActiveViewState(view);
        };
        if (placeRef.current.activeView === view) now();
        else pageChange(now);
    }, [openQuartermaster]);
    // The store page's correction; the address writer replaces the entry, so Back leaves the page.
    const replaceStoreItem = useCallback((view: StoreItemView, item: string | null) => {
        if (placeRef.current.activeView !== view) return;
        setStoreItem(item);
        setConsoleReplaceSeq((n) => n + 1);
    }, []);

    // v16 Events EB: Operations' tab (the board or Events). Walking in from another view is a page change; the other tab on
    // Operations swaps in place (a move all the same: the address writer pushes it).
    const openOperationsNow = useCallback((tab: OpsTab | null = null) => {
        setViewingMember(null);
        setViewingMemberId(null);
        setViewingEamId(null);
        setOpsTab(tab === 'board' ? null : tab);
        setActiveViewState('operations');
    }, []);
    const openOperations = useCallback((tab: OpsTab | null = null) => {
        if (placeRef.current.activeView === 'operations') openOperationsNow(tab);
        else pageChange(() => openOperationsNow(tab));
    }, [openOperationsNow]);
    // Broadcasts' tab, as Operations' (the other tab on Broadcasts swaps in place, a move the writer pushes); the message
    // open goes with the switch (Back reopens it).
    const openBroadcastsNow = useCallback((tab: BroadcastsTab | null = null) => {
        setViewingMember(null);
        setViewingMemberId(null);
        setViewingEamId(null);
        setBroadcastsTab(tab === 'eam' ? null : tab);
        setActiveViewState('broadcasts');
    }, []);
    const openBroadcasts = useCallback((tab: BroadcastsTab | null = null) => {
        if (placeRef.current.activeView === 'broadcasts') openBroadcastsNow(tab);
        else pageChange(() => openBroadcastsNow(tab));
    }, [openBroadcastsNow]);
    const replaceBroadcastsTab = useCallback((tab: BroadcastsTab | null) => {
        openBroadcastsNow(tab);
        setConsoleReplaceSeq((n) => n + 1);
    }, [openBroadcastsNow]);
    // Dispatch's and Service requests' tabs. Opening on a tab from another view is a page change; on the view it swaps in place. The view's own switch is a history step; the list's
    // correction on arrival replaces the entry (setConsoleReplaceSeq: the writer replaces, never pushes). The view as any walk-in opens it (every other view's place let go), then the
    // tab the address names.
    const openTabbedNow = useCallback((view: 'dispatch' | 'requests', tab: DispatchTab | RequestsTab | null) => {
        setActiveViewNow(view);
        if (view === 'dispatch') setDispatchTab(isDispatchTab(tab) && tab !== 'cad' ? tab : null);
        else setRequestsTab(tab === null || tab === 'open' || isDispatchTab(tab) ? null : tab);
    }, [setActiveViewNow]);
    const openDispatch = useCallback((tab: DispatchTab | null = null) => {
        if (placeRef.current.activeView === 'dispatch') openTabbedNow('dispatch', tab);
        else pageChange(() => openTabbedNow('dispatch', tab));
    }, [openTabbedNow]);
    const openRequests = useCallback((tab: RequestsTab | null = null) => {
        if (placeRef.current.activeView === 'requests') openTabbedNow('requests', tab);
        else pageChange(() => openTabbedNow('requests', tab));
    }, [openTabbedNow]);
    const switchDispatchTab = useCallback((tab: DispatchTab | null) => {
        setDispatchTab(tab === 'cad' ? null : tab);
    }, []);
    const switchRequestsTab = useCallback((tab: RequestsTab | null) => {
        setRequestsTab(tab === 'open' ? null : tab);
    }, []);
    const replaceRequestsTab = useCallback((tab: RequestsTab | null) => {
        setRequestsTab(tab === 'open' ? null : tab);
        setConsoleReplaceSeq((n) => n + 1);
    }, []);
    const viewEvent = useCallback((eventId: string) => {
        pageChange(() => {
            setSelectedEventId(eventId.toLowerCase());
            setActiveViewNow('event-detail');
        });
    }, [setActiveViewNow]);

    // Personnel's tab and the week it shows. The Roster carries no week. Walking in from another view is a page change; a
    // tab or a week on the roster swaps in place.
    const openRosterNow = useCallback((tab: RosterTab | null = null, week: string | null = null) => {
        setViewingMember(null);
        setViewingMemberId(null);
        setViewingEamId(null);
        const shown = tab === 'roster' ? null : tab;
        setRosterTab(shown);
        setRosterWeek(shown === null ? null : week);
        setActiveViewState('roster');
    }, []);
    const openRoster = useCallback((tab: RosterTab | null = null, week: string | null = null) => {
        if (placeRef.current.activeView === 'roster') openRosterNow(tab, week);
        else pageChange(() => openRosterNow(tab, week));
    }, [openRosterNow]);
    const replaceRoster = useCallback((tab: RosterTab | null = null, week: string | null = null) => {
        openRosterNow(tab, week);
        setConsoleReplaceSeq((n) => n + 1);
    }, [openRosterNow]);

    // The scope, the week and the day. Walking in from another view is a page change; a change on the week swaps in place. A
    // replace is a correction or a day picked on the strip (the entry is swapped, never pushed).
    const openWeekNow = useCallback((scope: WeekScope = 'mine', offset = 0, day: string | null = null) => {
        setViewingMember(null);
        setViewingMemberId(null);
        setViewingEamId(null);
        setWeekScope(scope);
        setWeekOffset(offset);
        setWeekDay(day);
        setActiveViewState('week');
    }, []);
    const openWeek = useCallback((scope: WeekScope = 'mine', offset = 0, day: string | null = null) => {
        if (placeRef.current.activeView === 'week') openWeekNow(scope, offset, day);
        else pageChange(() => openWeekNow(scope, offset, day));
    }, [openWeekNow]);
    const replaceWeek = useCallback((scope: WeekScope = 'mine', offset = 0, day: string | null = null) => {
        openWeekNow(scope, offset, day);
        setConsoleReplaceSeq((n) => n + 1);
    }, [openWeekNow]);

    // A Government page and the record on it. A record opens on a page it may sit on (its own when the one named is not).
    // An election, a bill, a motion, an order and an office have a page of their own (the record bar replaces the module
    // header), so a move into or out of one is the app's page transition, as a hull's record is, and any other move is a
    // page change. A flow to open (⌘K's Refer a case) rides with the page, never in the address; the same place with only
    // a flow to open changes nothing else. A form open as its own page rides in the address; one that does not fit its
    // place is dropped. Opening or leaving a form is a page change (the form replaces the page it sits on).
    const openGovernmentNow = useCallback((page: GovernmentPage = 'overview', record: GovernmentRecord | null = null, act: GovernmentAct | null = null, form: GovernmentForm | null = null) => {
        const shown = record ? governmentRecordPage(record, page) : page;
        setViewingMember(null);
        setViewingMemberId(null);
        setViewingEamId(null);
        setGovRecord(record);
        setGovPage(shown);
        setGovAct(act);
        setGovForm(form && governmentFormFits(form, shown, record) ? form : null);
        setActiveViewState('government');
    }, []);
    const openGovernment = useCallback((page: GovernmentPage = 'overview', record: GovernmentRecord | null = null, act: GovernmentAct | null = null, form: GovernmentForm | null = null) => {
        const shown = record ? governmentRecordPage(record, page) : page;
        const nextForm = form && governmentFormFits(form, shown, record) ? form : null;
        primePage('government', { govOverview: shown === 'overview' && record === null && nextForm === null });
        const p = placeRef.current;
        if (p.activeView === 'government' && shown === p.govPage && nextForm === p.govForm) {
            if (sameGovernmentRecord(record, p.govRecord)) {
                if (act) setGovAct(act);
                return;
            }
            if (!hasOwnGovernmentPage(record) && !hasOwnGovernmentPage(p.govRecord)) {
                openGovernmentNow(shown, record, act, nextForm);
                return;
            }
        }
        pageChange(() => openGovernmentNow(shown, record, act, nextForm));
    }, [openGovernmentNow, primePage]);
    const clearGovAct = useCallback(() => setGovAct(null), []);
    const replaceGovernment = useCallback((page: GovernmentPage = 'overview', record: GovernmentRecord | null = null, form: GovernmentForm | null = null) => {
        openGovernmentNow(page, record, null, form);
        setConsoleReplaceSeq((n) => n + 1);
    }, [openGovernmentNow]);

    // An Intelligence page, the subject open on it, the Index's filter and a flow to open. A subject's file sits on the
    // Index (its list); a filter rides only with the Index and no subject. Another page or subject is the app's page
    // transition; the same place with only a flow to open changes nothing else.
    const openIntelNow = useCallback((page: IntelPage = 'index', opts: IntelOpen = {}) => {
        setViewingMember(null);
        setViewingMemberId(null);
        setViewingEamId(null);
        const subject = opts.subject ?? null;
        setIntelSubject(subject);
        setIntelSubjectTab(subject !== null ? opts.tab ?? null : null);
        setIntelPage(subject !== null ? 'index' : page);
        setIntelHas(subject === null && page === 'index' ? opts.has ?? null : null);
        setIntelPlace(subject === null && page === 'index' && (opts.has ?? null) === null && isIntelPlaceKey(opts.place) ? opts.place : null);
        setIntelBulletinsTab(bulletinsTabOf(subject, page, opts.bulletinsTab));
        setIntelLanding(opts.landing === true && subject === null && page === 'index' && (opts.has ?? null) === null && !isIntelPlaceKey(opts.place));
        setIntelAct(opts.act ?? null);
        setSelectedDossierTarget(null);
        setActiveViewState('intel');
    }, []);
    const openIntel = useCallback((page: IntelPage = 'index', opts: IntelOpen = {}) => {
        const subject = opts.subject ?? null;
        // ⌘K named only a flow: inside Intelligence it opens where the reader is (their page, subject and filter kept).
        const actOnly = !!opts.act && subject === null && (opts.has ?? null) === null && (opts.tab ?? null) === null;
        const p = placeRef.current;
        if (p.activeView === 'intel' && actOnly) {
            setIntelAct(opts.act ?? null);
            return;
        }
        const shown: IntelPage = subject !== null ? 'index' : page;
        const has = subject === null && shown === 'index' ? opts.has ?? null : null;
        const at = subject === null && shown === 'index' && has === null && isIntelPlaceKey(opts.place) ? opts.place : null;
        if (p.activeView === 'intel' && shown === p.intelPage && subject === p.intelSubject && (opts.tab ?? null) === p.intelSubjectTab && has === p.intelHas && at === p.intelPlace
            && bulletinsTabOf(subject, page, opts.bulletinsTab) === p.intelBulletinsTab) {
            if (opts.act) setIntelAct(opts.act);
            return;
        }
        // A subject's file is a page of its own: opening one is a move, so Back returns to where it was opened.
        pageChange(() => openIntelNow(page, opts));
    }, [openIntelNow]);
    const replaceIntel = useCallback((page: IntelPage = 'index', opts: IntelOpen = {}) => {
        openIntelNow(page, opts);
        setConsoleReplaceSeq((n) => n + 1);
    }, [openIntelNow]);
    const clearIntelAct = useCallback(() => setIntelAct(null), []);

    // A People Ops page, its tab and a flow to open there. A tab rides only with a page that has it (the page's first is
    // null), and a move that names no tab opens the page's first (the avatar menu's Job gazette from My unit). Another page
    // or tab is the app's page transition; ⌘K naming only a flow on the page already open changes nothing else.
    const openPeopleOpsNow = useCallback((page: PeopleOpsPage | null = null, opts: PeopleOpsOpen = {}) => {
        setViewingMember(null);
        setViewingMemberId(null);
        setViewingEamId(null);
        setPeopleOpsPage(page);
        setPeopleOpsTab(peopleOpsTabOf(page, opts.tab));
        setPeopleOpsAct(opts.act ?? null);
        setPeopleOpsCase(opts.caseId ?? null);
        setUnitTab(opts.unitTab ?? 'overview');
        setActiveViewState(PEOPLE_OPS_VIEW);
    }, []);
    const openPeopleOps = useCallback((page: PeopleOpsPage | null = null, opts: PeopleOpsOpen = {}) => {
        const tab = peopleOpsTabOf(page, opts.tab);
        const flowOnly = opts.tab === undefined && !!opts.act;
        const p = placeRef.current;
        if (p.activeView === PEOPLE_OPS_VIEW && page === p.peopleOpsPage && (flowOnly || tab === p.peopleOpsTab) && (opts.caseId ?? null) === p.peopleOpsCase) {
            if (opts.act) setPeopleOpsAct(opts.act);
            return;
        }
        pageChange(() => openPeopleOpsNow(page, opts));
    }, [openPeopleOpsNow]);
    const replacePeopleOps = useCallback((page: PeopleOpsPage | null = null, opts: PeopleOpsOpen = {}) => {
        openPeopleOpsNow(page, opts);
        setConsoleReplaceSeq((n) => n + 1);
    }, [openPeopleOpsNow]);
    const clearPeopleOpsAct = useCallback(() => setPeopleOpsAct(null), []);

    // An Academy page, the record open on it and a flow to open there. A record sits on its kind's page. Another page or
    // record is the app's page transition; ⌘K naming only a flow on the page already open changes nothing else.
    const openAcademyNow = useCallback((page: AcademyPage | null = null, opts: AcademyOpen = {}) => {
        setViewingMember(null);
        setViewingMemberId(null);
        setViewingEamId(null);
        const record = opts.record ?? null;
        setAcademyRecord(record);
        setAcademyPage(record ? academyRecordPage(record) : page);
        setAcademyAct(opts.act ?? null);
        setActiveViewState(ACADEMY_VIEW);
    }, []);
    const openAcademy = useCallback((page: AcademyPage | null = null, opts: AcademyOpen = {}) => {
        const record = opts.record ?? null;
        const shown = record ? academyRecordPage(record) : page;
        const p = placeRef.current;
        if (p.activeView === ACADEMY_VIEW && shown === p.academyPage && sameAcademyRecord(record, p.academyRecord)) {
            if (opts.act) setAcademyAct(opts.act);
            return;
        }
        pageChange(() => openAcademyNow(page, opts));
    }, [openAcademyNow]);
    const replaceAcademy = useCallback((page: AcademyPage | null = null, opts: AcademyOpen = {}) => {
        openAcademyNow(page, opts);
        setConsoleReplaceSeq((n) => n + 1);
    }, [openAcademyNow]);
    const clearAcademyAct = useCallback(() => setAcademyAct(null), []);

    // A Marketplace page, the record open on it and a flow to open there. A record sits on its kind's page. Another page or
    // record is the app's page transition; ⌘K naming only a flow on the page already open changes nothing else.
    const openMarketplaceNow = useCallback((page: MarketplacePage | null = null, opts: MarketplaceOpen = {}) => {
        setViewingMember(null);
        setViewingMemberId(null);
        setViewingEamId(null);
        const record = opts.record ?? null;
        setMarketplaceRecord(record);
        setMarketplacePage(record ? MARKETPLACE_RECORD_PAGE[record.kind] : page);
        setMarketplaceAct(opts.act ?? null);
        setActiveViewState(MARKETPLACE_VIEW);
    }, []);
    const openMarketplace = useCallback((page: MarketplacePage | null = null, opts: MarketplaceOpen = {}) => {
        const record = opts.record ?? null;
        const shown = record ? MARKETPLACE_RECORD_PAGE[record.kind] : page;
        const p = placeRef.current;
        if (p.activeView === MARKETPLACE_VIEW && shown === p.marketplacePage && sameMarketplaceRecord(record, p.marketplaceRecord)) {
            if (opts.act) setMarketplaceAct(opts.act);
            return;
        }
        pageChange(() => openMarketplaceNow(page, opts));
    }, [openMarketplaceNow]);
    const replaceMarketplace = useCallback((page: MarketplacePage | null = null, opts: MarketplaceOpen = {}) => {
        openMarketplaceNow(page, opts);
        setConsoleReplaceSeq((n) => n + 1);
    }, [openMarketplaceNow]);
    const clearMarketplaceAct = useCallback(() => setMarketplaceAct(null), []);

    // An Alliances page, the record open on it and a flow to open there. A record sits on its kind's page. Another page or
    // record is the app's page transition; ⌘K naming only a flow on the page already open changes nothing else.
    const openAlliancesNow = useCallback((page: AlliancePage | null = null, opts: AlliancesOpen = {}) => {
        setViewingMember(null);
        setViewingMemberId(null);
        setViewingEamId(null);
        const record = opts.record ?? null;
        setAllianceRecord(record);
        setAlliancePage(record ? ALLIANCE_RECORD_PAGE[record.kind] : page);
        setAllianceAct(opts.act ?? null);
        setActiveViewState(ALLIANCES_VIEW);
    }, []);
    const openAlliances = useCallback((page: AlliancePage | null = null, opts: AlliancesOpen = {}) => {
        const record = opts.record ?? null;
        const shown = record ? ALLIANCE_RECORD_PAGE[record.kind] : page;
        const p = placeRef.current;
        if (p.activeView === ALLIANCES_VIEW && shown === p.alliancePage && sameAllianceRecord(record, p.allianceRecord)) {
            if (opts.act) setAllianceAct(opts.act);
            return;
        }
        pageChange(() => openAlliancesNow(page, opts));
    }, [openAlliancesNow]);
    const replaceAlliances = useCallback((page: AlliancePage | null = null, opts: AlliancesOpen = {}) => {
        openAlliancesNow(page, opts);
        setConsoleReplaceSeq((n) => n + 1);
    }, [openAlliancesNow]);
    const clearAllianceAct = useCallback(() => setAllianceAct(null), []);

    // The Wiki's section, the page open on it and the heading it scrolls to. A page is a record of Home's section; a heading
    // rides only with its page. Within the Wiki a move is the Wiki's own transition (the title and the cover carry across,
    // styles/wiki.css); walking in from elsewhere is the app's page transition.
    const openWikiNow = useCallback((tab: WikiTab = 'home', opts: WikiOpen = {}) => {
        setViewingMember(null);
        setViewingMemberId(null);
        setViewingEamId(null);
        const page = opts.page ?? null;
        setWikiTab(page ? 'home' : tab);
        setWikiPageId(page);
        setWikiHeading(page ? opts.heading ?? null : null);
        setActiveViewState(ENTITY_VIEWS.page);
    }, []);
    const openWiki = useCallback((tab: WikiTab = 'home', opts: WikiOpen = {}) => {
        const page = opts.page ?? null;
        const heading = page ? opts.heading ?? null : null;
        const p = placeRef.current;
        const onWiki = p.activeView === ENTITY_VIEWS.page;
        if (onWiki && p.wikiPageId === page && (page !== null || p.wikiTab === tab)) {
            // The same page asked again for another heading scrolls there; nothing else moves but the count of reopens.
            setWikiReopenSeq((n) => n + 1);
            if (heading !== p.wikiHeading) setWikiHeading(heading);
            return;
        }
        if (onWiki) withViewTransition(() => openWikiNow(tab, opts));
        else pageChange(() => openWikiNow(tab, opts));
    }, [openWikiNow]);
    const replaceWiki = useCallback((tab: WikiTab = 'home', opts: WikiOpen = {}) => {
        openWikiNow(tab, opts);
        setConsoleReplaceSeq((n) => n + 1);
    }, [openWikiNow]);

    // The same move, marked a correction: batched with it, so the address writer sees both in one render.
    // A correction never animates: it replaces an address the member did not choose.
    const replaceConsole = useCallback((page: ConsolePageId = 'home', item: string | null = null) => {
        openConsoleNow(page, item);
        setConsoleReplaceSeq((n) => n + 1);
    }, [openConsoleNow]);
    const replaceRecordTab = useCallback((tab: RecordTab) => {
        setRecordTab(tab);
        setConsoleReplaceSeq((n) => n + 1);
    }, []);
    const replaceOperationTab = useCallback((tab: OpTab | null) => {
        setOperationTab(tab);
        setConsoleReplaceSeq((n) => n + 1);
    }, []);

    // #1 Org Chart → Unit Detail navigation. Mirrors viewOperationDetails:
    // store the picked unit id and switch the active view to the detail route.
    const [selectedUnitDetailId, setSelectedUnitDetailId] = useState<number | null>(null);

    // dispatch-3: an open with an origin holds it (the address it was opened at, read at the press); a plain open lets it go.
    const viewRequestDetails = useCallback((request: HydratedServiceRequest, origin?: RequestOrigin) => {
        const held: HeldRequestOrigin | null = origin
            ? {
                ...origin,
                requestId: request.id,
                view: placeRef.current.activeView,
                fromHref: typeof window === 'undefined' ? null : window.location.href,
            }
            : null;
        pageChange(() => {
            setSelectedRequest(request);
            setRequestOrigin(held);
            setActiveViewNow('request-detail');
        });
    }, [setActiveViewNow]);
    // The origin speaks only while the record it was held for is on screen: another request, or any other view, is Service requests.
    const liveRequestOrigin = requestOrigin !== null && activeViewState === 'request-detail' && selectedRequest?.id === requestOrigin.requestId
        ? requestOrigin
        : null;
    const liveRequestOriginRef = useRef(liveRequestOrigin);
    useInsertionEffect(() => { liveRequestOriginRef.current = liveRequestOrigin; });
    const returnFromRequest = useCallback(() => {
        const origin = liveRequestOriginRef.current;
        if (origin === null) {
            setActiveView('requests');
            return;
        }
        // The address layer pushed one entry for the record over the origin's: step back onto it, so no entry is added and
        // the origin comes back as it stood (Dispatch on its tab). Without an entry of its own (no address layer), reopen it.
        if (origin.fromHref !== null && typeof window !== 'undefined' && window.location.href !== origin.fromHref) {
            window.history.back();
            return;
        }
        if (origin.reopen) origin.reopen();
        else setActiveView(origin.view);
    }, [setActiveView]);

    const viewOperationDetails = useCallback((operation: HydratedOperation, tab: OpTab | null = null) => {
        pageChange(() => {
            setSelectedOperation(operation);
            setOperationTab(tab);
            setActiveViewNow('operation-detail');
        });
    }, [setActiveViewNow]);

    // A correction never animates: it replaces an address the member did not choose.
    const replaceOperationDetails = useCallback((operation: HydratedOperation, tab: OpTab | null = null) => {
        setSelectedOperation(operation);
        setOperationTab(tab);
        setActiveViewNow('operation-detail');
        setConsoleReplaceSeq((n) => n + 1);
    }, [setActiveViewNow]);

    const openSettle = useCallback((operation: HydratedOperation) => {
        pageChange(() => {
            setSelectedOperation(operation);
            setOperationTab('debrief');
            setActiveViewNow('operation-settle');
        });
    }, [setActiveViewNow]);

    // The record on screen as the last commit left it, so a press starts the record's read only when it mounts a record that is
    // not already drawn (hooks/personnelRecordPrime.ts).
    const recordPlace: RecordPlace = { view: activeViewState, memberId: viewingMemberId };
    const recordPlaceRef = useRef(recordPlace);
    useInsertionEffect(() => { recordPlaceRef.current = recordPlace; });

    const viewMemberProfile = useCallback((user: User | number, tab: RecordTab = 'record') => {
        // The record's read starts with the press, beside its code; the record's first read takes it (one answer, 10 s at most).
        const memberId = typeof user === 'number' ? user : user.id;
        primePersonnelRecord(recordPlaceRef.current, { view: 'member-record', memberId });
        // Your own chip opens your own surface, code of its own beside the record page's: both start with the press.
        if (opensOwnSurface(memberId)) preloadView('me');
        pageChange(() => {
            setViewingMember(typeof user === 'number' ? null : user);
            setViewingMemberId(typeof user === 'number' ? user : user.id);
            setRecordTab(tab);
            // Your own chip, directory row or search result opens your own surface (MemberRecordView),
            // on its Record tab whatever tab it was last left on, as a bare `member-record` does.
            // Another member's record reads `recordTab`, never this (your own has no Manage: Overview).
            setMeTab(meTabOfRecord(tab));
            setActiveViewState('member-record');
        });
    }, []);

    const openMe = useCallback((tab: MeTab = 'record') => {
        primePersonnelRecord(recordPlaceRef.current, { view: 'me', memberId: null });
        pageChange(() => {
            setMeTab(tab);
            setActiveViewNow('me');
        });
    }, [setActiveViewNow]);
    const openMeRequest = useCallback((kind: MeRequestKind) => {
        setMeRequest(kind);
        openMe('requests');
    }, [openMe]);

    const viewEam = useCallback((eamId: string) => pageChange(() => {
        setViewingMember(null);
        setViewingMemberId(null);
        setViewingEamId(eamId.toLowerCase());
        // A message opens on the emergency messages.
        setBroadcastsTab(null);
        setActiveViewState('broadcasts');
    }), []);

    const viewUnitDetail = useCallback((unitId: number, tab: UnitTab = 'overview') => {
        pageChange(() => {
            setSelectedUnitDetailId(unitId);
            setUnitTab(tab);
            setActiveViewNow('unit-detail');
        });
    }, [setActiveViewNow]);
    const switchUnitTab = useCallback((tab: UnitTab) => setUnitTab(tab), []);
    const replaceUnitTab = useCallback((tab: UnitTab) => {
        setUnitTab(tab);
        setConsoleReplaceSeq((n) => n + 1);
    }, []);

    const viewDossier = useCallback((targetId: string) => {
        pageChange(() => {
            // After the walk in, which clears any target an earlier visit left.
            setActiveViewNow('intel');
            setSelectedDossierTarget(targetId);
        });
    }, [setActiveViewNow]);

    // The movers as one value for the tree's life (each is a state setter or a mover with no render state in its closure),
    // and the whole surface as a value that changes only when the place does.
    const actions = useMemo<NavigationActions>(() => ({
        setActiveView, replaceActiveView, setIsMobileSidebarOpen, setIsSidebarCollapsed, setIsRadioOpen, setIsOnlyCitizensOpen,
        setOperationAlert, setIsTogglingDuty,
        setSelectedRequest, setSelectedOperation, setSelectedUser, setSelectedHRApplicant,
        setEditingUnit, setEditingNotice, setEditingExternalTool, setEditingJob, setEditingInterview,
        setMeTab, openMeRequest, clearMeRequest,
        setRecordTab, replaceRecordTab, setOperationTab, replaceOperationTab,
        openConsole, replaceConsole,
        setFinanceSearch, openFinances, replaceFinances,
        openFleet, replaceFleet, openFleetDiagram, replaceFleetDiagram, openFleetAct, clearFleetAct,
        openGovernment, replaceGovernment, clearGovAct,
        openIntel, replaceIntel, clearIntelAct,
        openPeopleOps, replacePeopleOps, clearPeopleOpsAct,
        openAcademy, replaceAcademy, clearAcademyAct,
        openMarketplace, replaceMarketplace, clearMarketplaceAct,
        openAlliances, replaceAlliances, clearAllianceAct,
        openWiki, replaceWiki,
        openQuartermaster, openStoreItem, replaceStoreItem,
        openRoster, replaceRoster, openOperations, viewEvent,
        openBroadcasts, replaceBroadcastsTab,
        openDispatch, switchDispatchTab, openRequests, switchRequestsTab, replaceRequestsTab,
        openWeek, replaceWeek, setSelectedDossierTarget,
        viewRequestDetails, returnFromRequest, viewOperationDetails, replaceOperationDetails, openSettle,
        viewMemberProfile, openMe, viewEam, viewUnitDetail, switchUnitTab, replaceUnitTab, viewDossier,
    }), [
        setActiveView, replaceActiveView, setOperationAlert, openMeRequest, clearMeRequest, replaceRecordTab, replaceOperationTab,
        openConsole, replaceConsole, setFinanceSearch, openFinances, replaceFinances,
        openFleet, replaceFleet, openFleetDiagram, replaceFleetDiagram, openFleetAct, clearFleetAct,
        openGovernment, replaceGovernment, clearGovAct, openIntel, replaceIntel, clearIntelAct,
        openPeopleOps, replacePeopleOps, clearPeopleOpsAct, openAcademy, replaceAcademy, clearAcademyAct,
        openMarketplace, replaceMarketplace, clearMarketplaceAct, openAlliances, replaceAlliances, clearAllianceAct,
        openWiki, replaceWiki, openQuartermaster, openStoreItem, replaceStoreItem,
        openRoster, replaceRoster, openOperations, viewEvent,
        openBroadcasts, replaceBroadcastsTab,
        openDispatch, switchDispatchTab, openRequests, switchRequestsTab, replaceRequestsTab, openWeek, replaceWeek,
        viewRequestDetails, returnFromRequest, viewOperationDetails, replaceOperationDetails, openSettle,
        viewMemberProfile, openMe, viewEam, viewUnitDetail, switchUnitTab, replaceUnitTab, viewDossier,
    ]);

    const value = useMemo<NavigationContextType>(() => ({
        ...actions,
        activeView: activeViewState,
        selectedRequest, selectedOperation, selectedUser, selectedHRApplicant,
        editingUnit, editingNotice, editingExternalTool, editingJob, editingInterview,
        viewingMember, viewingMemberId, viewingEamId,
        meTab, meRequest, recordTab, operationTab,
        consolePage, consoleItem, consoleReplaceSeq,
        financePage, financeEntry, financeWho, financeSearch: financeSearchState, financeStatement,
        fleetPage, fleetHull, fleetQuery, fleetDiagram, fleetAct,
        govPage, govRecord, govAct, govForm,
        intelPage, intelSubject, intelSubjectTab, intelHas, intelPlace, intelBulletinsTab, intelAct, intelLanding,
        peopleOpsPage, peopleOpsTab, peopleOpsAct, peopleOpsCase,
        academyPage, academyRecord, academyAct,
        marketplacePage, marketplaceRecord, marketplaceAct,
        alliancePage, allianceRecord, allianceAct,
        wikiTab, wikiPageId, wikiHeading, wikiReopenSeq,
        qmPlace, qmHolder, storeItem,
        rosterTab, rosterWeek, opsTab, selectedEventId,
        broadcastsTab,
        dispatchTab, requestsTab,
        weekScope, weekOffset, weekDay,
        selectedDossierTarget, selectedUnitDetailId, unitTab,
        requestBackLabel: liveRequestOrigin?.label ?? null,
        requestBackMemberId: liveRequestOrigin?.memberId ?? null,
    }), [
        actions, activeViewState,
        selectedRequest, selectedOperation, selectedUser, selectedHRApplicant,
        editingUnit, editingNotice, editingExternalTool, editingJob, editingInterview,
        viewingMember, viewingMemberId, viewingEamId,
        meTab, meRequest, recordTab, operationTab,
        consolePage, consoleItem, consoleReplaceSeq,
        financePage, financeEntry, financeWho, financeSearchState, financeStatement,
        fleetPage, fleetHull, fleetQuery, fleetDiagram, fleetAct,
        govPage, govRecord, govAct, govForm,
        intelPage, intelSubject, intelSubjectTab, intelHas, intelPlace, intelBulletinsTab, intelAct, intelLanding,
        peopleOpsPage, peopleOpsTab, peopleOpsAct, peopleOpsCase,
        academyPage, academyRecord, academyAct,
        marketplacePage, marketplaceRecord, marketplaceAct,
        alliancePage, allianceRecord, allianceAct,
        wikiTab, wikiPageId, wikiHeading, wikiReopenSeq,
        qmPlace, qmHolder, storeItem,
        rosterTab, rosterWeek, opsTab, selectedEventId,
        broadcastsTab,
        dispatchTab, requestsTab,
        weekScope, weekOffset, weekDay,
        selectedDossierTarget, selectedUnitDetailId, unitTab,
        liveRequestOrigin,
    ]);

    // The shell's own flags, a value of their own that changes only with them.
    const flags = useMemo<ShellFlags>(() => ({
        isMobileSidebarOpen, isSidebarCollapsed, isRadioOpen, isOnlyCitizensOpen, operationAlert, isTogglingDuty,
    }), [isMobileSidebarOpen, isSidebarCollapsed, isRadioOpen, isOnlyCitizensOpen, operationAlert, isTogglingDuty]);

    return (
        <NavigationActionsContext value={actions}>
            <ShellFlagsContext value={flags}>
                <NavigationContext value={value}>{children}</NavigationContext>
            </ShellFlagsContext>
        </NavigationActionsContext>
    );
};

export const useNavigation = () => {
    const context = use(NavigationContext);
    if (!context) {
        throw new Error('useNavigation must be used within a NavigationProvider');
    }
    return context;
};
