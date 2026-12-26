// THE SCREEN'S REACH CLASS, the third layer of a triager's rule for a report's picture (lib/db/support/frames.ts
// triagerFrameRule; the screen rule, the reach rule, then this). Import-free, so the browser program may read it.
//
// The reach rule compares what the triager HOLDS with what the reporter held (permissions, clearance, markers). Some content
// reaches a member by a RELATION to a record instead (an operation's owner, staff or deputy; a restricted unit's member or
// lead; a case's party; a contract's counterparty; a seat holder; an instructor; a record's author), which no reach records.
// Each screen key a picture can record is therefore exactly one of:
//   'uniform'          what the screen draws depends only on permissions, clearance, markers, module switches and the viewer's
//                      OWN data: the reach rule suffices. { fullView: p } the screen also draws content reached by a relation,
//                      and holding the one permission p shows everything that relation shows: the triager must also hold p
//                      (permissionSatisfied, on the server). { relation: k } a page of ONE record of kind k whose relational
//                      content all follows the reporter's relation to that record, which the filing records: the triager must
//                      hold, for that same record NOW, a relation or a permission that shows everything the recorded one
//                      showed. Nothing recorded (a report filed before it was), the record gone, a failed read: the reporter's
//                      alone. 'reporterOnly' relational, and neither one permission nor one recorded relation shows all of it:
//                      the reporter's alone. A key the map does not name is reporter-only (fail closed); a screen each member
//                      sees their own (frames.ts screenIsEachMembersOwn) is reporter-only here too and is never loosened.
//                      Classified by evidence: each entry names the read or projection it rests on; where unsure, the stricter
//                      class. Kept whole by tests/screenReachParity.test.ts (every manifest key, every addressable record's
//                      view).
//
// Two relations recur. An OPERATION reads whole to its owner, roster and deputies (lib/opVisibility.ts:69-70,
// lib/operations/projection.ts:46-51, :72-74, :83-86); operations:manage is staff only on its OWN org's operations (:47-48),
// so a joint operation another org hosts reads whole to a seated member and as the stub to a manager (:60-64, :84-85): no one
// permission shows every operation a member may be shown. And a LINK in a text (an operation's, a wiki page's) resolves per
// reader through each kind's own gate (lib/db/wikiLinks.ts KIND_GATES: an operation by roster or RUN grant, a request to its
// client or responders, an intel record to its author): a filing records the targets the reporter's page resolved, and a
// triager must resolve every one of them now (lib/db/support/frameRelation.ts).

/** The records whose page a filing records the reporter's relation to (lib/db/support/frameRelation.ts). */
export const FRAME_RELATION_KINDS = ['operation', 'unit', 'wiki', 'hull', 'event', 'listing', 'course'] as const;
export type FrameRelationKind = (typeof FRAME_RELATION_KINDS)[number];

export type ScreenReach = 'uniform' | 'reporterOnly' | { readonly fullView: string } | { readonly relation: FrameRelationKind };

/** The record kind whose relation a screen's picture follows, or null when its class is not a relation (or no key is named). */
export function relationKindOf(screen: string | null): FrameRelationKind | null {
    if (screen === null) return null;
    const reach = screenReachOf(screen);
    return typeof reach === 'object' && 'relation' in reach ? reach.relation : null;
}

/**
 * The one id a picture's filing sends on a relation screen (the browser's `frameRecord`): the open operation's, the open
 * unit's as text, the open wiki page's, or the open hull's as text, as the address holds them; null on any other screen, on
 * the Wiki with no page open and on Fleet with no hull open (their homes and lists: no record, so reporter-only); the open
 * event's on its page; the open listing's on the Marketplace (its other pages, a contract and a trading record: reporter-only);
 * the open course's on its page in the Academy (its workspace, a run, an enrolment and a training record: reporter-only).
 * The server reads the relation itself. A PIN operation's stub
 * (`withheld: 'code'`) names nothing: its address draws the Operations board under the code dialog, which is reporter-only
 * (the server records nothing for a stub either).
 */
export function frameRecordFor(screen: string | null, held: { operationId?: string | null; operationStub?: boolean; unitId?: number | null; wikiPageId?: string | null; fleetHull?: number | null; eventId?: string | null; marketplaceListing?: string | null; academyCourse?: string | null }): string | null {
    const kind = relationKindOf(screen);
    if (kind === 'operation') return held.operationStub !== true && typeof held.operationId === 'string' && held.operationId !== '' ? held.operationId : null;
    if (kind === 'unit') return typeof held.unitId === 'number' && Number.isSafeInteger(held.unitId) && held.unitId > 0 ? String(held.unitId) : null;
    if (kind === 'wiki') return typeof held.wikiPageId === 'string' && held.wikiPageId !== '' ? held.wikiPageId : null;
    if (kind === 'hull') return typeof held.fleetHull === 'number' && Number.isSafeInteger(held.fleetHull) && held.fleetHull > 0 ? String(held.fleetHull) : null;
    if (kind === 'event') return typeof held.eventId === 'string' && held.eventId !== '' ? held.eventId : null;
    if (kind === 'listing') return typeof held.marketplaceListing === 'string' && held.marketplaceListing !== '' ? held.marketplaceListing : null;
    if (kind === 'course') return typeof held.academyCourse === 'string' && held.academyCourse !== '' ? held.academyCourse : null;
    return null;
}

/**
 * The page as it was drawn, sent with `frameRecord` (the browser's `frameDrawn`, lib/support/drawnRelation.ts): the relation
 * word the page's own read gave (an operation's viewer flags as a tie; a unit page's access; `reader` on a wiki page), whether
 * it drew what the unit owes, whether it drew the debrief's Awards panel, whether it drew a link chip, and the targets it drew
 * live (`reads`, `kind:id`: its links, a wiki page's Linked from operations, a hull's named operations), and whether a hull's
 * loan block named a partner org (`partner`). The server uses it only to narrow
 * (lib/db/support/frameRelation.ts).
 */
export interface FrameDrawn { tie: string; owes?: boolean; awards?: boolean; links?: boolean; partner?: boolean; restricted?: boolean; reads?: readonly string[] }

/** The tie a page held for its picture when reading its record is the page's one relation (a wiki page, an event, a listing, a course). */
export const READER_DRAWN_TIE = 'reader';
/** The tie a wiki page holds for its picture: reading it is the page's one relation (its own rule; its links each their own). */
export const WIKI_DRAWN_TIE = READER_DRAWN_TIE;

const UNIFORM = 'uniform' as const;
const REPORTER_ONLY = 'reporterOnly' as const;

export const SCREEN_REACH: Readonly<Record<string, ScreenReach>> = Object.freeze({
    // ── Each member's own (frames.ts screenIsEachMembersOwn: an ALWAYS gate, a gate a member holding nothing passes, no nav
    //    item, the console, a member's record). The screen rule already withholds these; the class says the same.
    dashboard: REPORTER_ONLY, // ALWAYS (navManifest.ts:256): Home's widgets are the viewer's
    requests: REPORTER_ONLY, // ALWAYS (navManifest.ts:257)
    'request-detail': REPORTER_ONLY, // ALWAYS (navManifest.ts:257)
    help: REPORTER_ONLY, // ALWAYS (navManifest.ts:366)
    admin: REPORTER_ONLY, // frames.ts SHOWN_BY_FINER_PERMISSIONS: the console's page is not recorded
    'member-record': REPORTER_ONLY, // frames.ts SHOWN_BY_FINER_PERMISSIONS
    finances: REPORTER_ONLY, // opens for every non-Client (navManifest.ts:334): My money
    logistics: REPORTER_ONLY, // the hub opens for every member while Quartermaster is on (navManifest.ts logisticsHubOn)
    'quartermaster-record': REPORTER_ONLY, // every member's own Q-Record (navManifest.ts:516)
    me: REPORTER_ONLY, // no nav item (NON_PLACE_LABELS)
    'comms-log': REPORTER_ONLY, // a member's own lines, a lead's units' nets (lib/db/commsLog.ts getCommsLog's readers): relational, no one permission shows it all
    account: REPORTER_ONLY, // a Client's own (CLIENT_NAV)
    profile: REPORTER_ONLY, // no member nav item (CLIENT_EXTRA_VIEWS)
    tos: REPORTER_ONLY, // no member nav item
    changelog: REPORTER_ONLY, // no member nav item
    search: REPORTER_ONLY, // no nav item (file.ts SUPPORT_EXTRA_VIEWS): lists what the REPORTER may read
    'whats-coming': REPORTER_ONLY, // no nav item: the viewer's own voices and months left, own-org backers to triage holders
    status: REPORTER_ONLY, // A gate a member holding nothing passes (navManifest.ts, !isClient); counts to senders, part names to admin:access
    'needs-you': REPORTER_ONLY, // The viewer's own inbox and owed work (subset notifications, user:manage:self); each member's own, never a triager's
    week: REPORTER_ONLY, // Mine is the viewer's own rows by relation (a seat, a roster row, an answer, a held watch, an owed vote); no one permission shows them all, so reporter-only until classified by evidence

    // ── Classified views: the content area and every layer outside it are shapes (lib/capture/classifiedViews.ts:12,
    //    CLASSIFIED_VIEW_KEYS), so nothing a relation decides is drawn in words; the shell follows the viewer's permissions.
    intel: UNIFORM,
    warrants: UNIFORM,
    'case-file-detail': UNIFORM, // the retired application file: redirects to the case (LegacyCaseRedirect), as security-vetting does
    'security-vetting': UNIFORM,

    // ── Operate ──
    operations: REPORTER_ONLY, // getOperations projects per viewer (lib/db/ops.ts:729-788), joint ops included (:750-751); text links (OperationsCentre.tsx:88)
    // getFullOperationDetails (ops.ts:1349-1533) projects ONE operation by the reader's relation to it: staff (the owner, or
    // operations:manage in the host org) and deputies read the notes and the join code, every seat ask (:1495-1501) and the
    // seat panel's sorties (api/actions/operations.ts:1127-1146); the staff who said what (:1505-1508) and the series' clock
    // (projection.ts:186-190); the roster a draft and a PIN operation whole (:83-86). The filing records the relation only to
    // an operation the reporter reads in full: a stub's address draws the Operations board under the code dialog (DashboardApp
    // OperationDetailViewWrapper), reporter-only, and an operation another org hosts never. It records whether its order or
    // debrief holds a link (ops.ts:1530) and the targets those links resolved for the reporter (each per reader by its own
    // kind's gate, asked of the triager now), and whether the debrief drew the Awards panel (opAwards.ts: a holder's own
    // nomination is never drawn to them). A joint operation another org hosts, read as an accepted ally reads it (ops.ts
    // verifyOperationAccess, projection.ts acceptedAlly; every link withheld to an ally, opTextLinks.ts projectOperationTexts),
    // is recorded with its host: a triager of the same guest org must read it in full as that ally now.
    'operation-detail': { relation: 'operation' as const },
    'operation-templates': REPORTER_ONLY, // the org's templates: each names its author; not yet classified by evidence
    // Lane 7: an operation's Settle page (`?view=operation-settle&operation=`). The payees follow the operation's roster (a
    // relation: settlementPlan.ts reads the participants of an operation the reader can see) and the accounts beside them
    // with their balances follow finance:manage (finance:list_accounts): neither one permission nor the operation relation
    // shows all of it.
    'operation-settle': REPORTER_ONLY,
    'operation-new': REPORTER_ONLY, // the overlap warning names the viewer's projected operations (CreateOperationView.tsx:85-88, :393-398), a joint PIN one included
    // ONE event (`?view=event-detail&event=`; with none it draws the Events tab, which names no record): event_detail's read rule
    // (lib/db/events.ts readReach) reaches a unit's event to its unit and the units under it and its author by relation, every
    // org event to every member, all of it to operations:manage. What the page draws beyond the row is the same for every
    // reader (the counts and the names going, live members only; the week after's two counts), the viewer's own answer, or by
    // permission (Change and Cancel, the place picker, the rebuild list's link). The filing records the event when the
    // reporter reads it now and the page held it drawn; the triager must read it by the same rule now (eventReadableBy).
    'event-detail': { relation: 'event' as const },
    'event-new': REPORTER_ONLY, // Allies too is drawn from the reader's own partner read, less each org withheld from THIS viewer (lib/db/alliances/reads/partners.ts readAlliancePartners, withheldOf); where unsure, the stricter class
    dispatch: REPORTER_ONLY, // the comms board: the viewer's own unit's net (lib/db/commsHear.ts:378-385), a request's client or responder (:411-415), an operation's owner (:462-467); comms:manage and operations:manage both needed
    // The nets editor takes no viewer (listNetsForEditor), but a comms manager without Dispatch has the comms board here too:
    // its operation nets reach the viewer by relation, an operation's owner whatever its clearance or markers and a PIN
    // operation's roster (lib/db/commsHear.ts hearableNets, lib/opVisibility.ts), as dispatch's. Never looser than dispatch's
    // while the board mounts here (tests/commsBoardOnComms.test.tsx).
    'radio-control': REPORTER_ONLY,
    // The log and the thread take no viewer (api/query.ts:4043-4049, :4068), but a live EAM's delivery panel names a member's
    // operation net only when the viewer may see the operation, and its OWNER always may, whatever its clearance or markers
    // (lib/db/eam.ts roomLabels, lib/opVisibility.ts:70; drawn at EamDeliveryPanel.tsx:127). roomLabels reads this org's
    // operations only and passes no host org, so operations:manage (opVisibility.ts:68-69) shows every name the owner does.
    broadcasts: { fullView: 'operations:manage' },
    // Every member opens it now (a gate a member holding nothing passes, navManifest.ts), so each member's own (frames.ts
    // screenIsEachMembersOwn): reporter-only, the stricter class. Its links are filtered by audience (lib/toolAudience.ts).
    'external-tools': REPORTER_ONLY,

    // ── People ──
    roster: REPORTER_ONLY, // "Your crew" for a crewed viewer: crewmates, hull, the crew's net (DutyRosterView.tsx:184, YourCrewCard.tsx; dutyCrews.ts:716-739)
    'org-chart': UNIFORM, // every unit's name, lead and count from the roster list (OrganisationView.tsx:306-317); "Your Unit" and the lock from the viewer's own unit and units:view_all (:13-14, :221)
    // ONE unit: a restricted unit whole to members, lead, units:view_all (lib/db/unitPage.ts:14-15, system.ts:3581); what it
    // owes to admin:config:units, the lead or unit:manage:own in it (unitPage.ts:264-265, :298-302). Its operations, concluded
    // (unitPage.ts:95-97, the owner's leg) and Coming up (UnitPage.tsx:355-361, the reader's own operations store: a draft or a
    // PIN operation by roster or grant), follow the reporter's relation to OTHER records: the filing records whether any did.
    'unit-detail': { relation: 'unit' as const },
    'people-ops': REPORTER_ONLY, // a case to its owner, access list, break-glass (lib/caseAccess.ts:93-98), an open transfer to its units' live leads (peopleOpsReads/transferAnswer.ts readTransferLeadView); Needs you and interviews the viewer leads or sits on (peopleOpsReads/needsYou.ts, interviews.ts:1-2)
    hr: REPORTER_ONLY, // the v15 key: People Ops' landing (navManifest.ts:298-300)
    'applicant-detail': REPORTER_ONLY, // redirects to the case file (LegacyCaseRedirect.tsx; DashboardApp.tsx:569)
    'internal-transfer-detail': REPORTER_ONLY, // redirects to the case file (DashboardApp.tsx:570)
    'internal-job-detail': REPORTER_ONLY, // redirects to the case file (DashboardApp.tsx:571)
    // Its pages (Learning, Instruction, Courses, Runs, Sign-off, Records) list per viewer: Instruction the runs the viewer
    // instructs (lib/db/academy/reads/instruction.ts), attendance only on runs the reader holds; a course's workspace edits
    // (lesson bodies projected per reader, unsaved links), a run and an enrolment read by the run's or course's instructors and
    // the learner, a training record by its own readers: all reporter-only. ONE course's page (`course=` with no phase) draws
    // its body only for a published course (CoursePage: its staff open any other as the workspace), and all of it is the same
    // for every reader (the outline, the intakes, the award and its holders, the competencies, who teaches it) but the viewer's
    // own (whether they qualify, their place on it) and their reading's length (the Wiki's rule, which the reach carries). The
    // filing records the course when the reporter reads it now and the page held it drawn; the triager must read it by the
    // course read's gate now (courseReadableBy).
    academy: { relation: 'course' as const },
    // A partner Withheld and Intelligence's counts on it follow Intelligence's reader (lib/db/alliances/reads/intelSight.ts:110-121), whose
    // own leg is the records the viewer AUTHORED (lib/db/intel/reads/common.ts:112-113, :152-155); intel:manage bypasses every leg
    // (lib/intelReader.ts:57-58, common.ts:120, :164); the rest is alliance:view/manage/sign, claims filter what every holder sees.
    alliances: { fullView: 'intel:manage' },

    // ── Assets ──
    // ONE hull's record (`?view=fleet&hull=`, drawn alone, FleetShell; the lists, Bookings, Setup and the diagrams name no
    // record, so reporter-only): readHullRecord (lib/db/fleetReads.ts) opens it by Fleet's claim ladder (lib/fleet/claim.ts
    // hullAccess: owner, borrower, notes, listed; a Private hull to its owner alone), the loan block in full to the owner, the
    // borrower or fleet:manage, a partner's label by Intelligence's reader (alliances/hullLoans.ts), its history's and
    // bookings' operations by the operation gate (fleetFilters.ts operationRefsFor), the repair's account and Aboard by
    // permission. The filing records the reporter's rung, the loan block and the operations shown.
    fleet: { relation: 'hull' as const },
    quartermaster: REPORTER_ONLY, // Issue kit (qm:manage) lists the viewer's visible operations (QuartermasterView.tsx:256, logisticsReads.ts:59-66): a joint one too (unsure: fullView operations:manage if joint ops are set aside)
    'quartermaster-catalogue': REPORTER_ONLY, // the same Issue kit dialog (unsure, as above)
    'quartermaster-requests': REPORTER_ONLY, // a unit ask's operation per viewer (lib/db/qmUnitAsks.ts:475-487, ledgerRedaction.ts:148-152 viewerCanSeeOperation): the owner reads it, manage only in its own org
    // The org's stock and open withdrawals. The read takes the viewer: an allied org's ask is labelled "Requested by <org>"
    // only when Intelligence's reader does not withhold that org (lib/db/warehouse.ts withholdAskers, alliances/reads/partners.ts
    // orgsWithheldFrom, intelSight.ts:110-121), and that reader's own leg is the records the viewer AUTHORED
    // (lib/db/intel/reads/common.ts:152-155), the same relation as alliances; intel:manage bypasses every leg (common.ts:119-120).
    // Stock draws only the asks' quantities (StockPage.tsx:297) and a withheld ask is relabelled, never dropped
    // (warehouse.ts:1336-1339), so its figures are the same for every viewer.
    warehouse: UNIFORM,
    'warehouse-withdrawals': { fullView: 'intel:manage' }, // draws the asker's label (WithdrawalsPage.tsx:214, :389); Mine is the viewer's own (:45)
    'warehouse-catalogue': UNIFORM, // the catalogue only (api/query.ts:3446)
    'warehouse-movements': UNIFORM, // readMovements takes no viewer; the kinds by permission (api/query.ts:3958-3964)
    'logistics-movements': UNIFORM, // the same read (api/query.ts:3958-3964)
    'logistics-short': UNIFORM, // short lists with no viewer filter; offers to the store manager by permission; myOffer the viewer's own (api/query.ts:3913-3932)
    'logistics-places': UNIFORM, // listPlaces has no viewer filter (api/query.ts:3986-3995)
    'logistics-era': UNIFORM, // era figures on admin:data:era alone (api/query.ts:3972-3975)
    blueprints: REPORTER_ONLY, // a crafter sees the requests they claimed (lib/db/blueprints.ts:565-566); the materials card only for the claiming crafter (craftCardModel.ts:14)
    'blueprints-craftable': UNIFORM, // others' offers without their owner, plus the viewer's own (lib/db/blueprints.ts:321-351)
    'blueprints-registry': UNIFORM, // every org blueprint (lib/db/blueprints.ts:280); owner tools only on the viewer's own (RegistryPage.tsx:96)
    // Its landing, Listings, My contracts, the Trading record, Org trades and Reports name no listing: a member side's contract
    // only to that member (lib/db/marketplace/sides.ts standingOn), the trader record by a counterparty, so reporter-only. ONE
    // listing (`&listing=`) is read by its ORG (lib/db/marketplace/ reads/listing.ts visibleListing takes no viewer: ours in
    // any state, another org's while it reaches us); its seller's face and record summary are by org too (reads/traders.ts
    // faceOf, readTraderSummary); what backs it in full by permission (mayReadLine: mayActForOrg or the line's view
    // permission); myOffer and the owner's Edit are the viewer's own. The filing records the listing when it reaches the org
    // and the page held it drawn; the triager is shown it while it still does.
    marketplace: { relation: 'listing' as const },
    // The old address: DashboardApp names no case for it and draws Home (`default`), whose Needs you and widgets are the viewer's
    // own by seat, case and vote (home/MemberHome.tsx:5-15), as `dashboard` is.
    'marketplace-listing': REPORTER_ONLY,

    // ── Org and the foot row (navigation option A) ──
    government: REPORTER_ONLY, // a closed hearing only to the case's people, no permission bypass (lib/db/government/justice/caseRow.ts:140-143)
    // ONE page (`?view=wiki&page=`; the home and tabs name no record, so reporter-only): the page rule is clearance and caveats
    // (lib/db/wikiGate.ts gateWikiPages, no permission bypass); its parent, Linked from's pages, Lessons (the course kind's
    // permission gate) and Staff notes (mayReadStaffNote: permissions, and the viewer's own note) follow permissions,
    // clearance and the viewer's own data (lib/db/wiki.ts getWikiPageDetail). Its links resolve per reader by each kind's
    // gate (lib/db/wikiLinks.ts KIND_GATES) and Linked from's Operations by the Operations verdict (opTextLinks.ts
    // readOperationBacklinks): the filing records the targets the reporter resolved, and the triager must read the page and
    // resolve every one of them now.
    wiki: { relation: 'wiki' as const },
});

/** A screen's class: the map's own entry, never an inherited name; any key it does not name is reporter-only (fail closed). */
export function screenReachOf(screen: string): ScreenReach {
    return Object.prototype.hasOwnProperty.call(SCREEN_REACH, screen) ? SCREEN_REACH[screen] : REPORTER_ONLY;
}
