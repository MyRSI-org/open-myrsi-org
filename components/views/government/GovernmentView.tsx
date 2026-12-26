import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { governmentTypeLabel } from '../../../lib/governmentTemplates';
import { useAuth } from '../../../contexts/AuthContext';
import { useData } from '../../../contexts/DataContext';
import { useIsFetching } from '../../../contexts/useIsFetching';
import { useWatchSubset } from '../../../contexts/useWatchSubset';
import { useGovernment } from '../../../contexts/GovernmentContext';
import { useNavigation } from '../../../contexts/NavigationContext';
import { useNotification } from '../../../contexts/NotificationContext';
import { useViewGateContext } from '../../../hooks/useJumpTo';
import { useNow } from '../../../hooks/useNow';
import { isClientTier } from '../../../lib/clientTier';
import { GOVERNMENT_RECORD_PAGES, formatAddress, isJusticeRecordKind, type GovernmentPage, type GovernmentRecord } from '../../../lib/addressable';
import { GOVERNMENT_NAV, PEOPLE_OPS_NAV, sectionForAddress, visibleActions, visibleSections } from '../../../lib/moduleNav';
import { canOpenGovernmentAddress, type ViewGateContext } from '../../../lib/navManifest';
import { canOpenView } from '../../../lib/viewGates';
import { ActionButton, ModuleHeader, PageBar, TabStrip, type ModuleSection, type PageCrumb } from '../../shared/ui';
import { MetaFacts } from '../../shared/nav/TabModuleNav';
import GovernmentOverview from './GovernmentOverview';
import GovernmentSetupWizard from './GovernmentSetupWizard';
import ElectionsTab from './ElectionsTab';
import ElectionRecordPage from './elections/ElectionRecordPage';
import LegislationTab from './LegislationTab';
import MotionsTab from './MotionsTab';
import OrdersTab, { type OrdersFilter } from './OrdersTab';
import BillRecordPage from './legislation/BillRecordPage';
import MotionRecordPage from './motions/MotionRecordPage';
import OrderRecordPage from './orders/OrderRecordPage';
import InstrumentChooser from './legislation/InstrumentChooser';
import { INSTRUMENT_VERB, newInstrumentWords, offeredInstruments, type Instrument } from './legislation/instruments';
import { instrumentsFor, liveOfficesOf } from './shell/govList';
import { ORDER_SCOPE_OF } from './orders/orderModel';
import type { GovOrderCounts } from '../../../lib/governmentReads';
import ConstitutionTab from './ConstitutionTab';
import { GOVERNMENT_BODY, RECORD_NOTICE, governmentPageOf, isOrderIssuer, resolveGovernmentAddress, withEverySection } from './shell/governmentPages';
// The office record page, the Overview's targets, and the strict read that alone may say "no government yet".
import OfficeRecordPage from './office/OfficeRecordPage';
import type { GovTarget } from './shell/govTargets';
import { primeGovRead, useGovRead } from './shell/useGovRead';
import { takePageReads } from '../../../hooks/pagePrime';
import { landOverview } from './overview/overviewModel';
import { BlockSkeleton, Unavailable } from './shell/states';
// Justice's two pages and two records.
import { CasesPage } from './justice/CasesPage';
import { JudgmentsPage } from './justice/JusticeLists';
import { JudgmentRecordPage } from './justice/JusticeRecords';
import CaseRecordPage from './justice/CaseRecordPage';
import ReferCaseDialog from './justice/ReferCaseDialog';

/**
 * Government, one view with pages. The module header is the kit ModuleHeader, as Finances and Fleet: the landmark,
 * "Government" as the page's h1, the government's type and size as its fact, Restructure (gov:admin) as its action,
 * and the sections this viewer may open (lib/moduleNav.ts GOVERNMENT_NAV: Overview, Elections, Legislation, Motions,
 * Orders, Constitution, each on its gate; a government's stored section set hides the others; hidden, never greyed). A
 * section's pages are page tabs at the top of the body (Legislation: Bills, Statute book; Orders: In force, All
 * orders, and My drafts for an issuer). Every record has a page of its own and wears the crumbs-only PageBar.
 *
 * Every page and record has an address (`?view=government&page=…&election=…`, lib/addressable.ts); a page this viewer cannot open, an old tab word
 * and a record that is not there are corrected in place (replaced, never pushed): a record answers its own ONE 404, and its list (an office: the
 * Overview) opens with the notice. The bodies are mounted with the shell's props: each page's one verb (Call an election, New on Legislation's two
 * pages, Raise a motion, Issue an order, Edit the constitution) is the header's primary on its own gate, and the body's own title row is left out.
 * A Client never reaches Government; the nav, the address gate and this view all refuse one (by the Client ROLE ID).
 *
 * A form that holds a page's worth is a page with its own address (`form=`, lib/addressable.ts GOVERNMENT_FORMS); Refer a
 * case (`page=cases&form=refer`), Restructure (`form=restructure`), Enter judgment on a case (`case=<id>&form=judgment`),
 * and a draft bill's or order's editor (`bill=<id>&form=edit`, `order=<id>&form=edit`). Each opens only for a viewer who
 * may use it; one who may not (or a form the address names where it does not fit) has it taken off the address in place,
 * replaced, never pushed.
 *
 * Justice is a section (Cases, Judgments) shown while the Justice mode is on or the viewer is in a case still open
 * (lib/moduleNav.ts). A case and a judgment are records reached by their address whatever the section shows, and for a
 * member WITHOUT gov:view this view is the case-only frame: it mounts only that record (crumbs, no sections, no bundle
 * read), the record's own read decides, and its ONE 404 is said in place (lib/navManifest.ts canOpenGovernmentAddress).
 */

const ORDER_FILTER: Readonly<Partial<Record<GovernmentPage, OrdersFilter>>> = Object.freeze({ orders: 'active', 'all-orders': 'all', 'my-drafts': 'drafts' });
const MISSING_WORDS = 'It may no longer exist, or it is outside what you can see.';

/** The pages whose body owns a create verb, each under the verb it shares (the three order lists share one). */
type VerbGroup = 'elections' | 'bills' | 'motions' | 'orders';
const VERB_GROUP: Readonly<Partial<Record<GovernmentPage, VerbGroup>>> = Object.freeze({
    elections: 'elections', bills: 'bills', statute: 'bills', motions: 'motions', orders: 'orders', 'all-orders': 'orders', 'my-drafts': 'orders',
});
const VERBS: Readonly<Record<VerbGroup, { label: string; icon: string }>> = Object.freeze({
    elections: { label: 'Call an election', icon: 'fa-check-to-slot' },
    // Legislation's verb names what this viewer may start (built below): one instrument opens its own form, several the
    // chooser, each only for whoever may start it.
    bills: { label: 'New', icon: 'fa-plus' },
    motions: { label: 'Raise a motion', icon: 'fa-hand' },
    orders: { label: 'Issue an order', icon: 'fa-gavel' },
});
/** Whether the strict read found a government ('none' only from a structure read that succeeded), else unknown. */
const landGovernmentExists = (raw: unknown): 'exists' | 'none' | 'unknown' | null => {
    const o = landOverview(raw);
    if (!o) return null;
    return o.structure.state !== 'ok' ? 'unknown' : o.structure.data.government ? 'exists' : 'none';
};

const GovernmentView: React.FC = () => {
    const { currentUser, hasPermission } = useAuth();
    const { orgMeta } = useData();
    const {
        governmentConfig, governmentPositions, governmentPositionHolders, governmentFloor, refreshGovernment,
    } = useGovernment();
    const { govPage, govRecord, govAct, govForm, openGovernment, replaceGovernment, clearGovAct, openPeopleOps } = useNavigation();
    const { addToast } = useNotification();
    const gate = useViewGateContext();
    const isClient = isClientTier(currentUser, orgMeta);
    // Whether this viewer may open Government itself (gov:view, the module on, never a Client). A member who may not is
    // here only for a case or a judgment (the case-only frame), which reads nothing but its own record.
    const viewOpen = !isClient && canOpenView('government', gate);
    // A signal re-reads the bundle only while this page shows it.
    useWatchSubset('government', viewOpen);
    const justiceRecord = govRecord && isJusticeRecordKind(govRecord.kind) ? govRecord : null;
    // A page that opens on the Overview with no bundle held waits for the bundle before the Overview mounts (and reads
    // `gov_overview`). Its read starts here instead, beside the bundle's, and the Overview (or the none-check, the same read)
    // takes it. Judged once, as the page opens: the same gate as the Overview (a viewer who may open Government).
    const [primesOverview] = useState(() => viewOpen && justiceRecord === null && govPage === 'overview' && govRecord === null && govForm === null && !governmentConfig);
    // What the navigation into this page started (hooks/pagePrime.ts), taken once as it mounts, for this viewer. The
    // Overview's strict read is held where its first read takes it, before any child mounts; the bundle's is landed by the
    // page's own forced read below. Nothing taken: the page reads as before.
    const [primed] = useState(() => {
        const reads = takePageReads('government', currentUser?.id);
        const overview = reads?.get('gov_overview');
        return { bundle: reads?.get('government') ?? null, dropOverview: overview ? primeGovRead('gov_overview', overview) : null };
    });
    useEffect(() => primed.dropOverview ?? (primesOverview ? primeGovRead('gov_overview') : undefined), [primed, primesOverview]);
    const bundlePrimeRef = useRef(primed.bundle);

    // The Orders page tabs' counts, from the list's first page (OrdersTab); none drawn while unread.
    const [orderCounts, setOrderCounts] = useState<GovOrderCounts | null>(null);
    // The clock the issuer test reads (a seat past its recorded term is not live), ticking, so a seat that lapses with the
    // page open takes My drafts with it.
    const nowMs = useNow().getTime();

    // One forced read as the page opens. Once it has settled (whatever it found), "the bundle found none" is an answer,
    // not a first render.
    const [bundleRead, setBundleRead] = useState(false);
    useEffect(() => {
        // The case-only frame never asks for the bundle (gov:view's): its record reads itself.
        if (!viewOpen) return;
        const started = bundlePrimeRef.current;
        bundlePrimeRef.current = null;
        void Promise.resolve(refreshGovernment(started ? { started } : undefined)).catch(() => undefined).finally(() => setBundleRead(true));
    }, [refreshGovernment, viewOpen]);

    // The spinner is for the first load only. A realtime refetch (every ballot cast broadcasts one) shows in the header
    // and keeps the page mounted, so an open dialog, form or voting booth keeps its input.
    const isSyncing = useIsFetching('government');
    const hasGovernment = !!governmentConfig;
    const isLoading = isSyncing && !hasGovernment;
    // Corrections wait for the government to be read: My drafts needs the seats, a stored section set the config.
    const [sawFetch, setSawFetch] = useState(false);
    if (isSyncing && !sawFetch) setSawFetch(true);
    const loaded = hasGovernment || (sawFetch && !isSyncing);
    const canAdmin = hasPermission('gov:admin');

    const issuer = useMemo(
        () => isOrderIssuer(currentUser?.id, governmentPositions, governmentPositionHolders, nowMs),
        [currentUser?.id, governmentPositions, governmentPositionHolders, nowMs],
    );
    const ctx: ViewGateContext = useMemo(() => ({ ...gate, government: { ...(gate.government ?? {}), issuer } }), [gate, issuer]);
    const sections = useMemo(() => visibleSections(GOVERNMENT_NAV, ctx), [ctx]);
    // The stored section set hides sections from the header and ⌘K only: a record's address opens on its page whenever
    // this viewer may open that page (an owed vote, a count to certify, a bill to conclude), whatever the set shows.
    const reachable = useMemo(() => visibleSections(GOVERNMENT_NAV, withEverySection(ctx)), [ctx]);
    const here = resolveGovernmentAddress(sections, reachable, govPage, govRecord);
    // A record whose section the set hides: its crumb names where it lives but opens nothing (that list is not shown).
    const listShown = !!here && sections.some((s) => s.key === here.section.key);
    const page: GovernmentPage = (here && governmentPageOf(here.page)) ?? 'overview';

    // Corrections, replaced in place: a page this viewer cannot open lands on their first page (a record that may sit on
    // the page it lands on stays open). A record that is not there answers its own ONE 404 (each record page's onGone).
    useEffect(() => {
        // A case or a judgment opens on its own page whatever the Justice section shows; its read decides.
        if (!loaded || isClient || sections.length === 0 || justiceRecord) return;
        if (page !== govPage) {
            replaceGovernment(page, govRecord && GOVERNMENT_RECORD_PAGES[govRecord.kind].includes(page) ? govRecord : null);
        }
    }, [loaded, isClient, sections.length, page, govPage, govRecord, replaceGovernment, justiceRecord]);

    // The page's one verb: the body says whether this viewer may (its own gate), the header draws it, and the body's own
    // dialog opens. A gate is the current verb group's only; a dialog asked for on another page never opens here.
    const group = VERB_GROUP[page] ?? null;
    const [verbGate, setVerbGate] = useState<{ group: VerbGroup; can: boolean } | null>(null);
    const onCanCreate = useCallback((can: boolean) => { if (group) setVerbGate({ group, can }); }, [group]);
    const [createFor, setCreateFor] = useState<GovernmentPage | null>(null);
    // The chooser may pick an instrument on another page: its dialog waits until that page is the one shown.
    const [createOn, setCreateOn] = useState<GovernmentPage | null>(null);
    if (createOn !== null) {
        if (createOn === page) { setCreateOn(null); setCreateFor(page); }
        // The address reached it but this viewer lands elsewhere (its section hidden): dropped, never left to open later.
        else if (govPage === createOn) setCreateOn(null);
    }
    if (createFor !== null && createFor !== page) setCreateFor(null);
    const createOpen = createFor === page;
    const onCreateClose = useCallback(() => setCreateFor(null), []);

    const go = useCallback((p: GovernmentPage, record: GovernmentRecord | null = null) => openGovernment(p, record), [openGovernment]);
    const onOpenOrder = useCallback((id: string | null) => openGovernment(page, id ? { kind: 'order', id } : null), [openGovernment, page]);
    // A bill, a motion or an order answered the ONE 404: its list opens with the notice, replaced in place.
    const onRecordGone = useCallback((kind: 'bill' | 'motion' | 'order', to: GovernmentPage) => {
        addToast(RECORD_NOTICE[kind], <i className="fa-solid fa-link-slash" />, '', { variant: 'warning', description: MISSING_WORDS });
        replaceGovernment(to, null);
    }, [addToast, replaceGovernment]);
    // What this viewer may start (the chooser and the verbs): from their LIVE seats, never `user.role`; the server decides again.
    // An instrument whose page this government does not show (its stored section set) is not offered: its form lives there.
    // gov:manage is read here, for the chooser alone (raising a motion), so the verb does not lean on the Overview's props.
    const mayRaiseAsManager = hasPermission('gov:manage');
    const instruments = useMemo(() => {
        const may = instrumentsFor(liveOfficesOf(currentUser?.id, governmentPositions, governmentPositionHolders, nowMs), mayRaiseAsManager);
        const shows = (p: GovernmentPage) => sectionForAddress(sections, { view: 'government', government: p }) !== null;
        return { bill: may.bill && shows('bills'), motion: may.motion && shows('motions'), order: may.order && shows('orders') };
    }, [currentUser?.id, governmentPositions, governmentPositionHolders, nowMs, mayRaiseAsManager, sections]);
    const offered = offeredInstruments(instruments);
    const [choosing, setChoosing] = useState(false);
    const pickInstrument = (kind: Instrument) => {
        setChoosing(false);
        const to: GovernmentPage = kind === 'bill' ? 'bills' : kind === 'motion' ? 'motions' : 'orders';
        if (to !== page) { openGovernment(to, null); setCreateOn(to); } else setCreateFor(to);
    };
    // An election's record answered the ONE 404: its list opens with the notice, replaced in place.
    const onElectionGone = useCallback(() => {
        addToast(RECORD_NOTICE.election, <i className="fa-solid fa-link-slash" />, '', { variant: 'warning', description: MISSING_WORDS });
        replaceGovernment('elections', null);
    }, [addToast, replaceGovernment]);
    const openElection = useCallback((id: number) => go('elections', { kind: 'election', id: String(id) }), [go]);
    // An office's record answered the ONE 404: the Overview opens with the notice, replaced in place.
    const onOfficeGone = useCallback(() => {
        addToast(RECORD_NOTICE.office, <i className="fa-solid fa-link-slash" />, '', { variant: 'warning', description: MISSING_WORDS });
        replaceGovernment('overview', null);
    }, [addToast, replaceGovernment]);
    const openTarget = useCallback((t: GovTarget) => go(t.page, t.record), [go]);
    // A case or a judgment that is not there (its ONE 404) leaves for its list with the notice, replaced in place (a list
    // this viewer may not open lands on their first page, as any page does).
    const onJusticeGone = useCallback((kind: 'case' | 'judgment') => {
        addToast(RECORD_NOTICE[kind], <i className="fa-solid fa-link-slash" />, '', { variant: 'warning', description: MISSING_WORDS });
        replaceGovernment(kind === 'case' ? 'cases' : 'judgments', null);
    }, [addToast, replaceGovernment]);
    const onCaseGone = useCallback(() => onJusticeGone('case'), [onJusticeGone]);
    const onJudgmentGone = useCallback(() => onJusticeGone('judgment'), [onJusticeGone]);
    const openCase = useCallback((id: string) => go('cases', { kind: 'case', id }), [go]);
    const openJudgment = useCallback((id: string) => go('judgments', { kind: 'judgment', id }), [go]);
    // Refer a case, the Cases page's one verb and a ⌘K row (lib/moduleNav.ts: mayRefer). ⌘K names the flow (`govAct`) with
    // the page: opened as the render notices the new name (never an effect's setState), so it runs once per naming.
    const referOffered = useMemo(() => visibleActions(GOVERNMENT_NAV, ctx).some((a) => a.key === 'refer'), [ctx]);
    // ⌘K's Refer a case lands on Cases and then on the form's own address (replaced: Back returns to where ⌘K was opened).
    useEffect(() => {
        if (govAct === null) return;
        clearGovAct();
        if (govAct === 'refer' && referOffered) replaceGovernment('cases', null, 'refer');
    }, [govAct, clearGovAct, referOffered, replaceGovernment]);
    const openRefer = useCallback(() => openGovernment('cases', null, null, 'refer'), [openGovernment]);
    const closeRefer = useCallback(() => openGovernment('cases', null), [openGovernment]);
    // The attestation's route: People Ops' Open a case for an officer who may open one there, else words.
    const peopleOpsCase = useMemo(() => visibleActions(PEOPLE_OPS_NAV, gate).some((a) => a.key === 'case'), [gate]);
    const onReferred = useCallback((caseId: string) => {
        void Promise.resolve(refreshGovernment()).catch(() => undefined);
        openCase(caseId);
    }, [refreshGovernment, openCase]);
    // Restructure (gov:admin): a page of its own over a government that stands.
    const openRestructure = useCallback(() => openGovernment('overview', null, null, 'restructure'), [openGovernment]);
    const closeRestructure = useCallback(() => openGovernment('overview', null), [openGovernment]);
    // Enter judgment: the case record's own form page (the record decides from its read's may.enterJudgment).
    const judgeCase = useCallback((id: string, open: boolean) => {
        if (open) openGovernment('cases', { kind: 'case', id }, null, 'judgment');
        else openGovernment('cases', { kind: 'case', id });
    }, [openGovernment]);
    // A record's form its read does not offer this viewer (Enter judgment, Edit) comes off the address, replaced.
    const dropForm = useCallback(() => replaceGovernment(govPage, govRecord, null), [replaceGovernment, govPage, govRecord]);
    // A form this viewer may not use is taken off the address once the bundle has answered (a judgment is the record's).
    const formRefused = (govForm === 'refer' && !referOffered) || (govForm === 'restructure' && (!canAdmin || !hasGovernment));
    useEffect(() => {
        if (!loaded || isClient || !formRefused) return;
        replaceGovernment(govPage, govRecord, null);
    }, [loaded, isClient, formRefused, govPage, govRecord, replaceGovernment]);
    // The bundle reads through safeFetch, so its "no government" may be a read that failed. Only the strict read decides:
    // the founding wizard (or "No government yet.") opens only when a read that succeeded found none. It is asked only
    // once the bundle's read has settled (never on the first render, before it starts) and only by a viewer who may open
    // Government (never behind "You can't open Government.").
    const bundleSettled = loaded || bundleRead;
    const bundleSaysNone = !hasGovernment && bundleSettled;
    const noneCheck = useGovRead(bundleSaysNone && !isClient && sections.length > 0 ? 'gov_overview' : null, landGovernmentExists, () => false);

    // A case or a judgment is a record page that reads its own strict record. For a viewer without gov:view this is the
    // case-only frame: crumbs that open nothing, no sections, and the 404 said in place (there is no list to go to).
    if (justiceRecord && canOpenGovernmentAddress(justiceRecord, gate)) {
        const isCase = justiceRecord.kind === 'case';
        const listShownHere = viewOpen && sections.some((s) => s.key === 'justice');
        const crumbs: PageCrumb[] = [
            { label: GOVERNMENT_NAV.label, ...(viewOpen ? { onClick: () => go('overview') } : {}), hideNarrow: true },
            { label: isCase ? 'Cases' : 'Judgments', ...(listShownHere ? { onClick: () => go(isCase ? 'cases' : 'judgments') } : {}) },
        ];
        const common = { id: justiceRecord.id, icon: GOVERNMENT_NAV.icon, crumbs, bodyClassName: GOVERNMENT_BODY };
        return isCase
            ? <CaseRecordPage key={justiceRecord.id} {...common} onGone={viewOpen ? onCaseGone : undefined} onOpenJudgment={openJudgment} onOpenSubject={viewOpen ? openTarget : undefined} judging={govForm === 'judgment'} onJudge={(open) => judgeCase(justiceRecord.id, open)} onJudgeRefused={dropForm} hearsGovernment={viewOpen} />
            : <JudgmentRecordPage key={justiceRecord.id} {...common} onGone={viewOpen ? onJudgmentGone : undefined} onOpenJudgment={openJudgment} onOpenCase={openCase} />;
    }

    if (isClient || sections.length === 0) {
        return (
            <div className="h-full flex flex-col bg-ground" data-testid="government-view">
                <PageBar icon={GOVERNMENT_NAV.icon} crumbs={[{ label: GOVERNMENT_NAV.label }]} />
                {/* Drawn as "No government yet" is (F review): a centred state with its glyph, never a bare line. */}
                <div className={`${GOVERNMENT_BODY} px-4 md:px-8`}>
                    <div className="sf-enter mx-auto max-w-[460px] py-14 text-center">
                        <span className="mx-auto mb-4 flex size-12 items-center justify-center rounded-xl border border-line bg-panel-2 text-faint" aria-hidden="true">
                            <i className="fa-solid fa-lock text-[18px]" />
                        </span>
                        <p className="text-[16px] font-semibold text-ink" data-testid="government-refused">{"You can't open Government."}</p>
                    </div>
                </div>
            </div>
        );
    }

    // The bundle found none, so the strict read decides: while it reads, the page loads; when it could not say, the page
    // says so (never the wizard over a government that may be live).
    const strictly = noneCheck.state.status === 'ok' ? noneCheck.state.data : null;
    if (bundleSaysNone && strictly !== 'none' && strictly !== 'exists') {
        const failed = noneCheck.state.status === 'error' || noneCheck.state.status === 'gone' || strictly === 'unknown';
        return (
            <div className="h-full flex flex-col overflow-hidden bg-ground" data-testid="government-view" data-gov-none-check="">
                <PageBar icon={GOVERNMENT_NAV.icon} crumbs={[{ label: GOVERNMENT_NAV.label }]} />
                <div className={`${GOVERNMENT_BODY} px-4 py-10 md:px-8`}>
                    {failed
                        ? <Unavailable words="Government couldn't be read." onRetry={() => { void noneCheck.reload(); void Promise.resolve(refreshGovernment()).catch(() => undefined); }} data-testid="government-unreadable" />
                        : (
                            <BlockSkeleton rows={9} className="py-2" />
                        )}
                </div>
            </div>
        );
    }

    // No government yet: the founding wizard for whoever may found one (gov:admin founds it here), a plain line for
    // everyone else. Both in the module's frame, so the page still says where you are.
    if (bundleSaysNone && strictly === 'none') {
        return (
            <div className="h-full flex flex-col overflow-hidden bg-ground" data-testid="government-view" data-gov-none="">
                <PageBar icon={GOVERNMENT_NAV.icon} crumbs={[{ label: GOVERNMENT_NAV.label }]} />
                <div className="flex-1 min-h-0 overflow-y-auto">
                    <div className={`${GOVERNMENT_BODY} px-4 py-4 md:px-8 md:py-5`}>
                        {canAdmin
                            ? <GovernmentSetupWizard founding onComplete={() => { void noneCheck.reload(); refreshGovernment(); }} />
                            : (
                                <div className="sf-enter mx-auto max-w-[460px] py-14 text-center" data-testid="government-none">
                                    <span className="mx-auto mb-4 flex size-12 items-center justify-center rounded-xl border border-line bg-panel-2 text-faint" aria-hidden="true">
                                        <i className="fa-solid fa-landmark text-[18px]" />
                                    </span>
                                    <p className="text-[16px] font-semibold text-ink">No government yet.</p>
                                    <p className="mt-1.5 text-[13.5px] leading-[1.55] text-mute">A government administrator sets it up. Its offices, elections and laws appear here once it is founded.</p>
                                </div>
                            )}
                    </div>
                </div>
            </div>
        );
    }

    // An election is a record page that reads its own strict record: the console, the booth and the count.
    if (govRecord?.kind === 'election' && here && page === 'elections') {
        const electionId = Number(govRecord.id);
        return (
            <ElectionRecordPage
                key={electionId}
                electionId={electionId}
                icon={GOVERNMENT_NAV.icon}
                crumbs={[{ label: GOVERNMENT_NAV.label, onClick: () => go('overview'), hideNarrow: true }, { label: here.section.label, ...(listShown ? { onClick: () => go('elections') } : {}) }]}
                onGone={onElectionGone}
                onOpenElection={openElection}
                bodyClassName={GOVERNMENT_BODY}
            />
        );
    }

    // An office is a record page that reads its own strict record.
    if (govRecord?.kind === 'office' && here && page === 'overview') {
        const officeId = Number(govRecord.id);
        return (
            <OfficeRecordPage
                key={officeId}
                officeId={officeId}
                icon={GOVERNMENT_NAV.icon}
                crumbs={[{ label: GOVERNMENT_NAV.label, onClick: () => go('overview'), hideNarrow: true }, { label: here.section.label, onClick: () => go('overview') }]}
                onGone={onOfficeGone}
                onOpen={openTarget}
                bodyClassName={GOVERNMENT_BODY}
            />
        );
    }

    // A bill, a motion and an order are record pages that read their own strict record (crumbs-only PageBar).
    if (govRecord && here && (govRecord.kind === 'bill' || govRecord.kind === 'motion' || govRecord.kind === 'order')) {
        const kind = govRecord.kind;
        const listPage: GovernmentPage = kind === 'bill' ? (page === 'statute' ? 'statute' : 'bills') : kind === 'motion' ? 'motions' : page;
        const crumbs: PageCrumb[] = [
            { label: GOVERNMENT_NAV.label, onClick: () => go('overview'), hideNarrow: true },
            // An order names its section ("Orders"), never the page tab it was opened from ("In force"), which the crumb's
            // own link still returns to; a bill names its page (Bills or the Statute book, both Legislation's).
            { label: here.section.pages.length > 1 && kind !== 'order' ? here.page.label : here.section.label, ...(listShown ? { onClick: () => go(listPage) } : {}) },
        ];
        const common = { icon: GOVERNMENT_NAV.icon, crumbs, bodyClassName: GOVERNMENT_BODY };
        const openBill = (id: number) => go(page === 'statute' ? 'statute' : 'bills', { kind: 'bill', id: String(id) });
        // A draft's editor is its record's own page (`form=edit`); the record decides who may use it, and a refusal is acted
        // on once the bundle (whose seats an order's edit reads) has answered.
        const edit = { editing: govForm === 'edit', onEdit: (open: boolean) => openGovernment(page, govRecord, null, open ? 'edit' : null), onEditRefused: loaded ? dropForm : undefined };
        if (kind === 'bill') return <BillRecordPage key={govRecord.id} {...common} {...edit} billId={Number(govRecord.id)} onGone={() => onRecordGone('bill', listPage)} onClosed={() => go(listPage)} onOpenBill={openBill} />;
        if (kind === 'motion') return <MotionRecordPage key={govRecord.id} {...common} motionId={Number(govRecord.id)} onGone={() => onRecordGone('motion', 'motions')} />;
        return <OrderRecordPage key={govRecord.id} {...common} {...edit} orderId={govRecord.id} onGone={() => onRecordGone('order', listPage)} onClosed={() => go(listPage)} onOpenBill={(id) => go('statute', { kind: 'bill', id: String(id) })} />;
    }

    // Refer a case and Restructure, each a page of its own (crumbs back, the commit band at the foot).
    if (govForm === 'refer' && page === 'cases' && referOffered && !isLoading) {
        return (
            <ReferCaseDialog
                icon={GOVERNMENT_NAV.icon}
                crumbs={[{ label: GOVERNMENT_NAV.label, onClick: () => go('overview'), hideNarrow: true }, ...(here ? [{ label: here.section.label, onClick: closeRefer }] : [])]}
                bodyClassName={GOVERNMENT_BODY}
                onClose={closeRefer}
                onReferred={onReferred}
                onPeopleOps={peopleOpsCase ? () => openPeopleOps('casework', { act: 'case' }) : null}
            />
        );
    }
    if (govForm === 'restructure' && page === 'overview' && canAdmin && hasGovernment) {
        return (
            <GovernmentSetupWizard
                frame="standalone"
                founding={false}
                titled={false}
                icon={GOVERNMENT_NAV.icon}
                crumbs={[{ label: GOVERNMENT_NAV.label, onClick: closeRestructure }]}
                bodyClassName={GOVERNMENT_BODY}
                onCancel={closeRestructure}
                onComplete={() => { closeRestructure(); refreshGovernment(); }}
            />
        );
    }

    // What is open in elections, legislation and motions rides their sections, said as "open" (never "waiting": nobody
    // owes it yet). A Draft only its author can move is not counted. All three are the bundle's exact head counts
    // (`governmentFloor`), never its lists; a count it could not read draws none.
    const sectionCount: Readonly<Record<string, number | null>> = { elections: governmentFloor.elections, legislation: governmentFloor.bills, motions: governmentFloor.motions };
    const officials = governmentPositionHolders.filter((h) => !h.endedAt).length;
    // Off the Overview only (which says its own from the strict read), so one screen never shows two counts.
    const vacant = governmentPositions.reduce((n, p) => n + Math.max(0, p.maxHolders - (p.currentHolders?.length || 0)), 0);
    const plural = (n: number, one: string, many: string) => `${n.toLocaleString('en-GB')} ${n === 1 ? one : many}`;

    const items: ModuleSection[] = sections.map((s) => {
        const count = sectionCount[s.key] ?? 0;
        const first = governmentPageOf(s.pages[0]) ?? 'overview';
        return {
            key: s.key, label: s.label, icon: s.icon, purpose: s.purpose,
            count: count > 0 ? count : null,
            countWord: 'open',
            current: here?.section.key === s.key,
            onSelect: () => go(first),
            href: formatAddress('/', { view: 'government', govPage: first }),
        };
    });

    const orderFilter = ORDER_FILTER[page];
    const pageTabs = here && here.section.pages.length > 1 ? (
        <TabStrip
            aria-label={`${here.section.label} pages`}
            className="mb-5"
            value={page}
            onChange={(k) => go(k as GovernmentPage)}
            items={here.section.pages.map((p) => {
                const key = governmentPageOf(p) ?? 'overview';
                const scope = orderFilter ? ORDER_SCOPE_OF[key] : undefined;
                const n = scope && orderCounts ? orderCounts.scopes[scope] : null;
                return { key, label: p.label, ...(typeof n === 'number' ? { badge: n } : {}) };
            })}
        />
    ) : null;

    const hasConstitution = !!governmentConfig?.constitutionContent && Object.keys(governmentConfig.constitutionContent).length > 0;
    // Legislation's verb names what it starts: the one instrument this viewer may start ("Draft a bill"), else them all.
    const legislationVerb = offered.length === 0 ? null
        : offered.length === 1
            ? { label: INSTRUMENT_VERB[offered[0]], icon: offered[0] === 'bill' ? 'fa-pen-nib' : offered[0] === 'motion' ? VERBS.motions.icon : VERBS.orders.icon }
            : { label: newInstrumentWords(offered), icon: VERBS.bills.icon };
    const verb = page === 'cases'
        ? (referOffered ? { label: 'Refer a case', icon: 'fa-file-signature' } : null)
        : group === 'bills'
        ? legislationVerb
        : group && verbGate?.group === group && verbGate.can
        ? VERBS[group]
        : page === 'constitution' && canAdmin
            ? { label: hasConstitution ? 'Edit the constitution' : 'Draft the constitution', icon: 'fa-pen' }
            : null;
    const shell = { embedded: true, createOpen, onCreateClose, onCanCreate };

    return (
        <div className="h-full flex flex-col overflow-hidden bg-ground" data-testid="government-view" data-gov-page={page}>
            <ModuleHeader
                icon={GOVERNMENT_NAV.icon}
                title={GOVERNMENT_NAV.label}
                sectionsLabel={GOVERNMENT_NAV.label}
                sections={items}
                meta={(
                    // By worth: who sits, what stands empty, what kind of government. Syncing last, so a re-read (every vote
                    // cast) never pushes the facts along. On the Overview the page says each of these once (its identity
                    // line and its structure, from its own read), so the header carries none of them there.
                    <MetaFacts parts={[
                        hasGovernment && page !== 'overview' && plural(officials, 'official', 'officials'),
                        hasGovernment && page !== 'overview' && vacant > 0 && { text: plural(vacant, 'vacant seat', 'vacant seats'), tone: 'warn' as const },
                        page !== 'overview' && governmentConfig?.governmentType ? formatGovernmentType(governmentConfig.governmentType) : null,
                        isSyncing && 'Syncing',
                    ]} />
                )}
                // Restructure is the page's other act (a quiet button from md, the More menu on a phone, so the page's verb
                // keeps the title's line); the verb is the primary.
                more={canAdmin ? [{ key: 'restructure', label: 'Restructure', icon: 'fa-gear', onSelect: openRestructure, testId: 'government-restructure' }] : undefined}
                actions={verb ? (
                    <ActionButton variant="primary" size="sm" className="max-md:min-h-11" icon={<i className={`fa-solid ${verb.icon} text-[11px]`} aria-hidden="true" />} onClick={() => (page === 'cases' ? openRefer() : group !== 'bills' ? setCreateFor(page) : offered.length === 1 ? pickInstrument(offered[0]) : setChoosing(true))} data-testid="government-verb">
                        {verb.label}
                    </ActionButton>
                ) : undefined}
            />

            <div className="flex-1 min-h-0 overflow-y-auto">
                <div className={`${GOVERNMENT_BODY} px-4 py-4 md:px-8 md:py-5`} data-gov-body="">
                    {pageTabs}

                    {(isLoading || (page === 'overview' && !hasGovernment && !bundleSettled)) && (
                        <BlockSkeleton rows={9} className="py-2" />
                    )}

                    {/* The Overview reads its own strict read (its identity, the structure, the attention list). */}
                    {/* Not before the bundle has settled: the Overview's own read would start, then be dropped by the spinner. */}
                    {!isLoading && page === 'overview' && (hasGovernment || bundleSettled) && (
                        <GovernmentOverview onOpen={openTarget} constitution={governmentConfig?.constitutionContent} />
                    )}
                    {!isLoading && page === 'elections' && (
                        <ElectionsTab {...shell} onViewElection={(e) => openElection(e.id)} />
                    )}
                    {!isLoading && (page === 'bills' || page === 'statute') && (
                        <LegislationTab
                            key={page}
                            {...shell}
                            scope={page === 'statute' ? 'statute' : 'bills'}
                            onViewLegislation={(l) => go(page, { kind: 'bill', id: String(l.id) })}
                        />
                    )}
                    {!isLoading && page === 'motions' && <MotionsTab {...shell} onViewMotion={(m) => go('motions', { kind: 'motion', id: String(m.id) })} />}
                    {!isLoading && orderFilter && (
                        <OrdersTab
                            {...shell}
                            filter={orderFilter}
                            onOpenOrder={onOpenOrder}
                            onCounts={setOrderCounts}
                        />
                    )}
                    {/* Justice's two pages. */}
                    {!isLoading && page === 'cases' && <CasesPage onOpenCase={openCase} />}
                    {!isLoading && page === 'judgments' && <JudgmentsPage onOpenJudgment={openJudgment} />}
                    {!isLoading && page === 'constitution' && (
                        <ConstitutionTab governmentConfig={governmentConfig} canAdmin={canAdmin} embedded editOpen={createOpen} onEditClose={onCreateClose} />
                    )}
                </div>
            </div>

            {/* The Legislation header's New: which instrument, each only for whoever may start it. */}
            {choosing && <InstrumentChooser may={instruments} onPick={pickInstrument} onClose={() => setChoosing(false)} />}

        </div>
    );
};

// One list of type words (lib/governmentTemplates.ts), every v15 word kept.
const formatGovernmentType = governmentTypeLabel;

export default GovernmentView;
