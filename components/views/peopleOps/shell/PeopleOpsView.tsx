import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useAuth, useFormatDate } from '../../../../contexts/AuthContext';
import { useData } from '../../../../contexts/DataContext';
import { usePeopleOpsOpen } from '../../../../contexts/DataCoreContext';
import { useIsFetching } from '../../../../contexts/useIsFetching';
import { useMembers } from '../../../../contexts/MembersContext';
import { useHR } from '../../../../contexts/HRContext';
import { useNavigation } from '../../../../contexts/NavigationContext';
import { useModalActions } from '../../../../contexts/useModalActions';
import { useNotification } from '../../../../contexts/NotificationContext';
import { useViewGateContext } from '../../../../hooks/useJumpTo';
import { useOpenNotificationLink } from '../../../../hooks/useOpenNotificationLink';
import { isClientTier } from '../../../../lib/clientTier';
import { HR_CASE_FILE_PERMS } from '../../../../lib/hrPerms';
import { formatAddress } from '../../../../lib/addressable';
import { PEOPLE_OPS_CASEWORK_PERMISSION } from '../../../../lib/peopleOps';
import { PEOPLE_OPS_UPDATE_EVENT } from '../../../../lib/peopleOpsRealtime';
import type { CaseListRow, PeopleInterviewRow, TransferLeadStage } from '../../../../lib/peopleOpsReads';
import { requestInboxRefresh } from '../../../../lib/inboxRefresh';
import { HR_READER, PEOPLE_OPS_NAV, peopleOpsNeedsYouJoined, peopleOpsPositionsDoor, visibleActions, visibleSections, type PeopleOpsAct } from '../../../../lib/moduleNav';
import { canOpenConsolePage, canOpenPeopleOpsAddress } from '../../../../lib/navManifest';
import { canOpenView } from '../../../../lib/viewGates';
import { JobPostingStatus } from '../../../../types';
import { ActionButton, ModuleHeader, PageBar, SkeletonRows, TabStrip, type HeaderAct, type ModuleSection } from '../../../shared/ui';
import { SKELETON_DELAY_MS } from '../../../shared/ui/surface/useShownAfter';
import { useScrollResetOn } from '../../../shared/ui/surface/useScrollResetOn';
import PageBody from '../../../shared/ui/surface/PageBody';
import { MetaFacts } from '../../../shared/nav/TabModuleNav';
import { needsPeopleOpsCorrection, pageOfSection, peopleOpsFacts, resolvePeopleOpsPlace, tabOfPage, type Fact, type FactsInput } from './peopleOpsShellModel';
import NeedsYouPage from '../needsYou/NeedsYouPage';
import { actionable, needsYouFacts, needsYouModel } from '../needsYou/needsYouModel';
import CaseworkRegister from '../casework/CaseworkRegister';
import type { CaseworkFact } from '../casework/caseworkModel';
import OpenCaseSheet from '../casework/OpenCaseSheet';
import { CASE_GIVEN_WORDS } from '../caseFile/GiveCase';
import { withheldFileOffersAct } from '../caseFile/caseFileModel';
import {
    peopleOpsAct, readCaseworkPage, readDeclineCooldownDays, readInterviewEdit, readInterviews, readInterviewSheet, readNeedsYou, readOfficerCount, readOnboardingPage,
    readMyApplications, readOpenings, readRecruitment, readCaseOfficers, readDecideFacts, wordsOf, type NeedsYouRead,
} from '../peopleOpsClient';
import RecruitmentPage from '../recruitment/RecruitmentPage';
import { AddApplicantSheet } from '../recruitment/RecruitmentDialogs';
import InterviewsPage from '../interviews/InterviewsPage';
import OpeningsPage from '../openings/OpeningsPage';
import { hasNoHandle } from '../../onboarding/onboardingCopy';
import { openingsReadKey, type Names } from '../openings/openingsModel';
import OnboardingPage from '../onboarding/OnboardingPage';
import { isManageFilter, type ManageFilter } from '../manage/managePeopleModel';

// Casework's Members and Clients are Manage › People (ManagePeoplePage); their v15 bodies are deleted.
import MyApplicationsTab from '../../hr/MyApplicationsTab';
import MyTransfersTab from '../../hr/MyTransfersTab';
import AdminJobsTab from '../../admin/AdminJobsTab';
import ProtocolsMoved from './ProtocolsMoved';
import { dialogIntent, onIntent } from '../../../../lib/screenPreload';
import { usePeopleOpsBootRead } from '../../../../hooks/usePeopleNeeds';
import { preloadable } from '../../../../lib/preloadable';
import { peekBootAddress } from '../../../../lib/addressable';

// The case file, Manage › People and My unit are code of their own (lib/preloadable.tsx), so People Ops' first load carries none
// of them. Each is started when it is about to be opened: a row that opens a case (the bodies of Needs you, Casework and
// Recruitment's board), the Manage section's tab, the My unit tab. Drawn as the kit's skeleton (after its delay) while the code
// is on its way; no `reload` (a part of a page: its failure is said in the page's boundary).
const pageWait = <SkeletonRows label="Loading" rows={4} bar="h-16 rounded-xl" delay={SKELETON_DELAY_MS} className="py-4" />;
const CaseFilePage = preloadable(() => import('../caseFile/CaseFilePage'), { fallback: pageWait });
const ManagePeoplePage = preloadable(() => import('../manage/ManagePeoplePage'), { fallback: pageWait });
const OwnUnitPage = preloadable(() => import('../../personnel/unit/UnitPage').then((m) => ({ default: m.OwnUnitPage })), { fallback: pageWait });
// A boot straight onto a case (every case notice's link): its file's code starts as this file lands, beside the boot's read,
// as it did when it was part of this file. Code only (the boot address's own page, lib/bootAddress.ts).
if (peekBootAddress().entity?.kind === 'case') void CaseFilePage.preload();
const caseIntent = onIntent(() => { void CaseFilePage.preload(); });
const manageIntent = onIntent(() => { void ManagePeoplePage.preload(); });
const ownUnitIntent = onIntent(() => { void OwnUnitPage.preload(); });

/**
 * People Ops, one view with pages. The header is the kit ModuleHeader, as Intelligence and Government: the people glyph,
 * "People Ops" as the page's h1, the page's facts ("9 open · 1 overdue"), the sections this viewer may open (lib/moduleNav.ts
 * PEOPLE_OPS_NAV: Needs you, Recruitment, Casework, Onboarding, Openings, each on its own permission, hidden never greyed,
 * never a Client), the page's own flow as the primary action (Add applicant on Recruitment, Open a case on Casework, Post a
 * vacancy on Openings, each on the gate its v15 button had) and the Positions door in `more`. A section's pages are page
 * tabs.
 *
 * Needs you is its own page over `people_needs_you`, and Casework's Cases is the register over `people_casework`, its header
 * facts read from the register's own first page. Open a case opens the conduct sheet on `hr:open_case`. A case row opens the
 * case file the app holds today (the v15 view, until the new case file lands at its address).
 *
 * Every page has an address (`?view=people-ops&page=…&tab=…`, lib/addressable.ts). The bare view is the viewer's landing
 * (Needs you for an HR reader, else Openings), never written itself: the shell names it, and that write carries the walk-in's
 * push (walking in again on the landing adds nothing). A page or tab this viewer cannot open, and every old address
 * (`?view=hr`, the five state-only case-file views), are corrected in place: replaced, never pushed; Back onto a case file the
 * app still holds reopens it. The v15 hub's stored tab (`hr_active_tab`) steers nothing now and is removed.
 */
/** The pages whose rows open a case's file. */
const OPENS_CASES: ReadonlySet<string> = new Set(['needs-you/overview', 'casework/cases', 'recruitment/board']);

const PeopleOpsView: React.FC = () => {
    const { currentUser, hasPermission } = useAuth();
    const { refreshHR, orgMeta, units = [], ranks = [], certifications = [], specializationTags = [] } = useData();
    const hrSyncing = useIsFetching('hr');
    const { members, securityClearances } = useMembers();
    const { hrApplicants, hrJobs, hrTemplates } = useHR();
    const fmt = useFormatDate();
    const timeZone = (fmt as { prefs?: { timezone?: string } }).prefs?.timezone || undefined;
    const { peopleOpsPage, peopleOpsTab, peopleOpsAct: pendingAct, peopleOpsCase, openPeopleOps, replacePeopleOps, clearPeopleOpsAct, openConsole, openAcademy } = useNavigation();
    const { openCreateJobModal, openScheduleInterviewModal, openEditInterviewModal } = useModalActions();
    const { addToast, confirm } = useNotification();
    const openLink = useOpenNotificationLink();
    const gate = useViewGateContext();
    const isClient = isClientTier(currentUser, orgMeta);

    const navSections = useMemo(() => visibleSections(PEOPLE_OPS_NAV, gate), [gate]);
    const acts = useMemo(() => visibleActions(PEOPLE_OPS_NAV, gate), [gate]);
    const hrReader = HR_READER(gate);

    // ── Needs you: the viewer's own work, read for the section's count on every page and drawn on its page. Read for every
    // People Ops member: an HR reader's section is always drawn; anyone else's joins while it holds work (below). Not
    // while a case is the page: the case page draws neither the count nor the page, so nothing is read for it there (the
    // answer already held stays, which keeps a lead's joined section); leaving the case reads it again. ──
    const onCase = !!peopleOpsCase;
    const needsYouRead = !isClient && navSections.length > 0 && !onCase;
    const [needs, setNeeds] = useState<{ status: 'loading' | 'ready' | 'error'; read: NeedsYouRead | null }>({ status: 'loading', read: null });
    // A re-read keeps the rows on screen until it lands (a failure keeps them and says so).
    const landNeeds = useCallback((read: Promise<NeedsYouRead>) => {
        read.then(
            (answer) => setNeeds({ status: 'ready', read: answer }),
            () => setNeeds((n) => ({ status: 'error', read: n.read })),
        );
    }, []);
    const loadNeeds = useCallback(() => landNeeds(readNeedsYou()), [landNeeds]);
    // A boot straight onto People Ops: the mount's first read is the one the bell asks for the same boot (hooks/usePeopleNeeds.ts
    // usePeopleOpsBootRead), never a second run of the reader. Only the first, and only where the mount opened on a read: every
    // later read (Try again, a claim, the relay, leaving a case) is this page's own.
    const bootRead = usePeopleOpsBootRead();
    const bootReadRef = useRef(bootRead);
    useLayoutEffect(() => { bootReadRef.current = bootRead; }, [bootRead]);
    const firstReadRef = useRef(true);
    useEffect(() => {
        const first = firstReadRef.current;
        firstReadRef.current = false;
        if (!needsYouRead) return;
        landNeeds((first ? bootReadRef.current?.() : null) ?? readNeedsYou());
    }, [needsYouRead, landNeeds]);
    // One instant for the facts and ages, taken once per mount, not a ticking clock.
    const [now] = useState(() => Date.now());
    const caseworker = hasPermission(PEOPLE_OPS_CASEWORK_PERMISSION);
    // An interview's Conduct opens Recruitment › Interviews: drawn only for a viewer who may open it (hidden, never greyed).
    const canOpenInterviews = useMemo(
        () => navSections.some((s) => s.key === 'recruitment' && s.pages.some((p) => tabOfPage(p) === 'interviews')),
        [navSections],
    );
    const needsModel = useMemo(
        () => (needs.read ? needsYouModel(needs.read, now, caseworker, false, canOpenInterviews) : null),
        [needs.read, now, caseworker, canOpenInterviews],
    );
    // A member who is not an HR reader joins Needs you (a unit lead answers a transfer there) while their own read holds People Ops work they can
    // do from it (a lead's transfer stage or a sponsor's ask answered on its row, a row whose verb opens somewhere they may go), or while the
    // address names it (a notice's link, before the read lands). A row with nothing to press (an ask no longer theirs, an interview whose page
    // they cannot open) does not bring it. It is never their landing: that stays Openings.
    const holdsWork = !!needsModel && needsModel.yours.some(actionable);
    const joined = useMemo(() => peopleOpsNeedsYouJoined(gate), [gate]);
    const joins = !isClient && joined !== null && !navSections.some((s) => s.key === 'needs-you') && (holdsWork || peopleOpsPage === 'needs-you');
    const sections = useMemo(() => (joins && joined ? [joined, ...navSections] : navSections), [joins, joined, navSections]);
    const place = isClient ? null : resolvePeopleOpsPlace(sections, peopleOpsPage, peopleOpsTab, hrReader);

    // Kept on the case page too (once per mount): the case file reads the hr bundle for an application's row (Schedule) and
    // the interview protocols' names (CaseFilePage `held`, `protocolOf`).
    // Not for a member who opens a case without People Ops (the case-only frame): the hr read is People Ops' own.
    const viewOpen = canOpenView('people-ops', gate);
    useEffect(() => { if (!isClient && viewOpen) void refreshHR(); }, [refreshHR, isClient, viewOpen]);
    // While People Ops is open, a member's tab re-reads `hr` on a case, interview, onboarding or pipeline change.
    usePeopleOpsOpen();
    // The v15 hub opened on a stored tab; People Ops opens on the address (or the landing), so the leftover goes.
    useEffect(() => { try { localStorage.removeItem('hr_active_tab'); } catch { /* blocked storage: it steers nothing anyway */ } }, []);

    // Corrections, replaced in place: the landing named, a page or tab this viewer cannot open, an old address.
    // A case open as the record (`&case=`) is its own page: nothing to correct under it.
    useEffect(() => {
        if (place === null || peopleOpsCase) return;
        if (needsPeopleOpsCorrection(place, peopleOpsPage, peopleOpsTab)) replacePeopleOps(place.page, { tab: place.tab });
    }, [place, peopleOpsPage, peopleOpsTab, peopleOpsCase, replacePeopleOps]);

    // ── Open a case: the conduct sheet, on Casework's header and ⌘K; Add applicant: Recruitment's sheet. ──
    const [openingCase, setOpeningCase] = useState(false);
    const [addingApplicant, setAddingApplicant] = useState(false);

    // The header's flows, each on its own gate (PEOPLE_OPS_NAV.actions: hidden, never greyed).
    const mayRun = useCallback((act: string) => acts.some((a) => a.key === act), [acts]);
    // The modal registry's flow (Post a vacancy); Open a case and Add applicant are this view's own sheets.
    const runRegistry = useCallback(() => { openCreateJobModal(); }, [openCreateJobModal]);
    const run = (act: PeopleOpsAct) => {
        if (act === 'case') setOpeningCase(true);
        else if (act === 'applicant') setAddingApplicant(true);
        else runRegistry();
    };
    // ⌘K named a flow: it opens once People Ops is on screen, only where the header would offer it, and the name goes. The
    // sheet is this view's own state, so ⌘K's Open a case opens it as the act arrives (during render); the others are the
    // modal registry's and open from the effect.
    const [seenAct, setSeenAct] = useState<PeopleOpsAct | null>(null);
    if (pendingAct !== seenAct) {
        setSeenAct(pendingAct);
        if (pendingAct === 'case' && !isClient && mayRun('case')) setOpeningCase(true);
        if (pendingAct === 'applicant' && !isClient && mayRun('applicant')) setAddingApplicant(true);
    }
    useEffect(() => {
        if (pendingAct === null) return;
        if (pendingAct === 'vacancy' && !isClient && mayRun(pendingAct)) runRegistry();
        clearPeopleOpsAct();
    }, [pendingAct, isClient, mayRun, runRegistry, clearPeopleOpsAct]);

    // Manage › People's tabs, the Manage pages this viewer may open. A tab pressed is a history step; one reached by an
    // arrow key, Home or End swaps the entry in place.
    const manageSection = place?.section.key === 'manage' ? place.section : null;
    const manageFilters = useMemo<ManageFilter[]>(
        () => (manageSection ? manageSection.pages.map(tabOfPage).filter(isManageFilter) : []),
        [manageSection],
    );
    const onManageFilter = useCallback((k: ManageFilter) => openPeopleOps('manage', { tab: k }), [openPeopleOps]);
    const onManageKeyFilter = useCallback((k: ManageFilter) => replacePeopleOps('manage', { tab: k }), [replacePeopleOps]);

    const [officers, setOfficers] = useState<number | null>(null);
    // A case open as the page (its address resolves to the landing beneath it) is not Needs you: its officer count waits.
    const onNeedsYou = place?.page === 'needs-you' && !onCase;
    // The count only decides whether Unclaimed folds to one line (one officer), so it is read once the read holds an unclaimed
    // row: a roster-wide scan for a band that is not drawn would decide nothing.
    const holdsUnclaimed = (needsModel?.unclaimed?.length ?? 0) > 0;
    useEffect(() => {
        if (!onNeedsYou || !caseworker || !holdsUnclaimed) return undefined;
        let live = true;
        void readOfficerCount().then((n) => { if (live) setOfficers(n); });
        return () => { live = false; };
    }, [onNeedsYou, caseworker, holdsUnclaimed]);

    // A change to a case re-reads Needs you and page 1 of the register (an id-only relay; a later page holds still).
    const [caseworkSignal, setCaseworkSignal] = useState(0);
    useEffect(() => {
        const on = () => { if (needsYouRead) loadNeeds(); setCaseworkSignal((n) => n + 1); };
        window.addEventListener(PEOPLE_OPS_UPDATE_EVENT, on);
        return () => window.removeEventListener(PEOPLE_OPS_UPDATE_EVENT, on);
    }, [needsYouRead, loadNeeds]);
    const [caseworkFacts, setCaseworkFacts] = useState<CaseworkFact[]>([]);
    const [onboardingFacts, setOnboardingFacts] = useState<Fact[]>([]);

    const [recruitmentFacts, setRecruitmentFacts] = useState<Fact[] | null>(null);
    // Openings' count is the page's own read (people_openings), never the v15 bundle's vacancies.
    const [openingFacts, setOpeningFacts] = useState<Fact[] | null>(null);
    const onRecruitment = place?.page === 'recruitment';
    const [cooldownDays, setCooldownDays] = useState<number | null>(null);
    const holdsSetup = hasPermission('hr:admin');
    useEffect(() => {
        // The cooldown is hr:admin's to read (people_ops_setup); anyone else's Decline dialog says the date after.
        if (!onRecruitment || !holdsSetup) return undefined;
        let live = true;
        readDeclineCooldownDays().then((d) => { if (live) setCooldownDays(d); }, () => { if (live) setCooldownDays(null); });
        return () => { live = false; };
    }, [onRecruitment, holdsSetup]);
    const loadAllInterviews = useMemo(() => (hasPermission('hr:recruiter') ? () => readInterviews('all', 100, null) : undefined), [hasPermission]);
    const openings = useMemo(
        () => hrJobs.filter((j) => (j.status as JobPostingStatus) === JobPostingStatus.Open).map((j) => ({ id: String(j.id), title: j.title })),
        [hrJobs],
    );
    // The Openings page re-reads when a vacancy is added, removed or saved, never because the HR bundle was read again
    // and answered the same vacancies.
    const openingsKey = useMemo(() => openingsReadKey(hrJobs), [hrJobs]);
    const positionsOf = useCallback((userId: number) => {
        const m = members.find((x) => x.id === userId) as { positions?: Array<{ id: number; name: string }> } | undefined;
        return (m?.positions ?? []).map((x) => ({ id: x.id, name: x.name }));
    }, [members]);
    const nameOf = useCallback((userId: number) => members.find((x) => x.id === userId)?.name ?? 'A member', [members]);
    // The Accept dialog's placement lists (each part offered only for its permission, in the dialog).
    const placementLists = useMemo(() => ({
        units: units.map((u) => ({ id: u.id, name: u.name })),
        ranks: ranks.map((r) => ({ id: r.id, name: r.name })),
        clearances: [...(securityClearances ?? [])].sort((a, b) => a.level - b.level).map((c) => ({ id: c.id, name: c.name, level: c.level })),
    }), [units, ranks, securityClearances]);
    const protocolOf = useCallback((templateId: number | null) => {
        const t = templateId === null ? undefined : hrTemplates.find((x) => x.id === templateId);
        return t ? { name: t.name, questions: t.questions?.length ?? 0 } : null;
    }, [hrTemplates]);
    const toast = useCallback((words: string, tone: 'success' | 'error') => addToast(words, null, '', { variant: tone }), [addToast]);
    // A card's act (a move, hold, resume, decline or accept) changes the status the application file shows, read from the hr
    // subset: it is read again after each, so the file opened next shows the act's status at once.
    const recruitmentAct = useCallback(async (action: string, payload: Record<string, unknown>) => {
        const answer = await peopleOpsAct(action, payload);
        void refreshHR();
        return answer;
    }, [refreshHR]);
    // Reschedule: the dialog opens on the row's sheet (protocol, lead, panel, slot); a refusal is said in its words.
    const reschedule = useCallback((row: PeopleInterviewRow) => {
        readInterviewEdit(row.id, row.candidateName)
            .then(openEditInterviewModal)
            .catch((err: unknown) => toast(wordsOf(err, "That interview couldn't be read. Try again."), 'error'));
    }, [openEditInterviewModal, toast]);
    const deleteInterview = useCallback(async (interviewId: string) => {
        const ok = await confirm({ title: 'Delete this interview?', message: 'Its answers and verdict go with it. This cannot be undone.', confirmText: 'Delete', variant: 'danger' });
        if (!ok) return false;
        try {
            await peopleOpsAct('hr:delete_interview', { interviewId });
            toast('Interview deleted.', 'success');
            return true;
        } catch (err) {
            toast(wordsOf(err, "That interview wasn't deleted. Try again."), 'error');
            return false;
        }
    }, [confirm, toast]);

    // Openings: the bars' parts by name, from the lists the member already holds (never another read).
    const requirementNames: Names = useMemo(() => ({
        units: new Map(units.map((u) => [u.id, u.name])),
        ranks: new Map(ranks.map((r) => [r.id, r.name])),
        certifications: new Map(certifications.map((c) => [c.id, c.name])),
        specialisations: new Map(specializationTags.map((s) => [s.id, s.name])),
    }), [units, ranks, certifications, specializationTags]);

    // A case opens its file, which reads itself: one 404 for anything the viewer may not see.
    const canOpenCase = useCallback((_id: string) => true, []);
    const openCase = useCallback((id: string) => openPeopleOps(null, { caseId: id }), [openPeopleOps]);
    const claim = useCallback(async (caseId: string) => {
        try {
            await peopleOpsAct('hr:claim_case', { caseId });
            addToast("Claimed. It's yours now.", null, '', { variant: 'success' });
            loadNeeds();
            setCaseworkSignal((n) => n + 1);
        } catch (err) {
            addToast(wordsOf(err, "That case wasn't claimed. Try again."), null, '', { variant: 'error' });
        }
    }, [addToast, loadNeeds]);
    // A unit lead answers a transfer stage on its Needs you row (hr:answer_transfer_stage, the stage the row showed as its
    // compare-and-set). Then Needs you and the inbox read again: the stage's owed row was resolved quietly (no signal).
    const answerTransfer = useCallback(async (caseId: string, stage: TransferLeadStage, answer: 'approved' | 'declined', reason?: string) => {
        await peopleOpsAct('hr:answer_transfer_stage', { caseId, stage, answer, ...(reason ? { reason } : {}) });
        addToast(answer === 'approved' ? 'Endorsed.' : 'Declined.', null, '', { variant: 'success' });
        requestInboxRefresh();
        loadNeeds();
    }, [addToast, loadNeeds]);
    // A sponsor's ask and an owed clearance grant answer on their rows (SponsorAnswer, ClearanceGrantRow); then Needs you reads
    // again (each row's own resolve signals nobody but the clearance desk, and the inbox is read again by the row).
    const owedActs = useMemo(() => ({
        act: peopleOpsAct,
        onAnswered: loadNeeds,
        onToast: (words: string, tone: 'success' | 'error') => addToast(words, null, '', { variant: tone }),
    }), [loadNeeds, addToast]);
    // An unowned Restricted case is given by a manager (hr:reassign_case): nobody short of full access can take it.
    const giveCase = useMemo(() => (hasPermission('hr:manager') ? {
        selfId: currentUser?.id ?? null,
        readOfficers: readCaseOfficers,
        onGive: async (caseId: string, toUserId: number) => {
            await peopleOpsAct('hr:reassign_case', { caseId, toUserId });
            addToast(CASE_GIVEN_WORDS, null, '', { variant: 'success' });
            loadNeeds();
            setCaseworkSignal((n) => n + 1);
        },
    } : undefined), [hasPermission, currentUser, addToast, loadNeeds]);
    const caseMembers = useMemo(
        () => members.filter((m) => m.id !== currentUser?.id && !isClientTier(m, orgMeta)),
        [members, currentUser, orgMeta],
    );
    // Whom hr:nominate takes: a live member (it refuses the nominator, a Client and anyone who left).
    const nominees = useMemo(() => caseMembers.filter((m) => !m.departedAt), [caseMembers]);

    const facts: FactsInput = useMemo(() => ({
        applications: hrApplicants,
        caseload: HR_CASE_FILE_PERMS.some((p) => hasPermission(p)),
        selfId: currentUser?.id ?? null,
        now,
    }), [hrApplicants, hasPermission, currentUser, now]);
    // The shell's scroller opens each page at its top, and a Back lands where the reader was (the body below is keyed the same).
    const scrollerRef = useRef<HTMLDivElement>(null);
    useScrollResetOn(scrollerRef, place === null ? null : `people-ops/${place.page}/${place.tab}`);

    // A case opens on its own for any member who is not a Client (canOpenPeopleOpsAddress: the sponsor it asks, a transfer's
    // unit lead, People Ops' own readers); its read decides what they see (the ONE 404 for everyone else).
    if (peopleOpsCase && canOpenPeopleOpsAddress(peopleOpsCase, gate)) {
        return (
            <div className="h-full" data-testid="people-ops-view" data-people-ops-case="">
                <CaseFilePage key={peopleOpsCase} caseId={peopleOpsCase} />
            </div>
        );
    }

    if (place === null) {
        return (
            <div className="h-full flex flex-col bg-ground" data-testid="people-ops-view">
                <PageBar icon={PEOPLE_OPS_NAV.icon} crumbs={[{ label: PEOPLE_OPS_NAV.label }]} />
                <p className="px-4 py-14 sm:px-6 text-[15px] font-semibold text-ink" data-testid="people-ops-refused">{"You can't open People Ops."}</p>
            </div>
        );
    }

    const page = place.page;
    const tab = place.tab;
    const items: ModuleSection[] = sections.map((s) => {
        const sPage = pageOfSection(s) ?? 'openings';
        const first = tabOfPage(s.pages[0]);
        const mine = s.key === 'needs-you' && needsModel ? needsModel.waiting : 0;
        return {
            key: s.key, label: s.label, icon: s.icon, purpose: s.purpose,
            // Needs you counts the viewer's own owed work: quiet, red only when some of it is overdue, never pulsing.
            count: mine > 0 ? mine : null,
            ...(mine > 0 && needsModel && needsModel.overdue > 0 ? { countTone: 'risk' as const } : {}),
            ...(mine > 0 && needsModel?.yoursFloor ? { countFloor: true } : {}),
            current: s.key === place.section.key,
            ...(s.key === 'manage' ? { intent: manageIntent } : {}),
            onSelect: () => openPeopleOps(sPage, { tab: first }),
            href: formatAddress('/', { view: 'people-ops', peopleOpsPage: sPage, peopleOpsTab: first ?? undefined }),
        };
    });
    const pageFacts: Fact[] = page === 'needs-you'
        ? (needsModel ? needsYouFacts(needsModel) : [])
        : page === 'casework' && tab === 'cases' ? caseworkFacts
            : page === 'recruitment' ? (recruitmentFacts ?? [])
                : page === 'openings' ? (openingFacts ?? [])
                    : page === 'onboarding' ? onboardingFacts
                        : peopleOpsFacts(page, facts);
    const primary = acts.find((a) => 'peopleOps' in a.address && a.address.peopleOps === page);
    const more: HeaderAct[] = peopleOpsPositionsDoor(gate)
        ? [{ key: 'positions', label: 'Positions', icon: 'fa-id-badge', onSelect: () => openConsole('structure.positions'), testId: 'people-ops-positions' }]
        : [];
    // Manage › People draws its own tabs (ManagePeoplePage), each with its count.
    const pageTabs = place.section.pages.length > 1 && page !== 'manage'
        ? place.section.pages.map((p) => {
            const key = tabOfPage(p) ?? p.key;
            return { key, label: p.label, ...(page === 'openings' && key === 'my-unit' ? { intent: ownUnitIntent } : {}) };
        })
        : null;
    const onTab = (t: string) => openPeopleOps(page, { tab: t });
    const at = `${page}/${tab}`;
    // Needs you draws nothing from the hr bundle: its Syncing is its own read's alone (the bundle is read on for the other pages).
    const syncing = page === 'needs-you' ? needs.status === 'loading' : hrSyncing;

    return (
        <div className="h-full flex flex-col overflow-hidden bg-ground" data-testid="people-ops-view" data-people-ops-page={page} data-people-ops-tab={tab}>
            <ModuleHeader
                icon={PEOPLE_OPS_NAV.icon}
                title={PEOPLE_OPS_NAV.label}
                sectionsLabel={PEOPLE_OPS_NAV.label}
                sections={items}
                meta={<MetaFacts parts={[syncing && 'Syncing', ...pageFacts]} />}
                more={more.length > 0 ? more : undefined}
                actions={primary ? (
                    <ActionButton variant="primary" size="sm" className="max-md:min-h-11" icon={<i className={`fa-solid ${primary.icon} text-[11px]`} aria-hidden="true" />} onClick={() => run(primary.key as PeopleOpsAct)} {...(primary.key === 'vacancy' && dialogIntent('create-job'))} data-testid={`people-ops-act-${primary.key}`}>
                        {primary.label}
                    </ActionButton>
                ) : undefined}
            />

            <div ref={scrollerRef} className="flex-1 min-h-0 min-w-0 overflow-y-auto overflow-x-hidden custom-scrollbar px-4 py-4 md:px-8 md:py-5" data-shell-scroller="">
                <PageBody gutter={false}>
                    {pageTabs && <TabStrip items={pageTabs} value={tab} onChange={onTab} onKeySelect={(t) => replacePeopleOps(page, { tab: t })} className="mb-5" idPrefix="people-ops-tab" />}
                    <div key={page === 'manage' ? page : at} className="animate-rise" data-people-ops-body={at} {...(at === 'recruitment/interviews' && hasPermission('hr:recruiter') && dialogIntent('interview'))} {...(OPENS_CASES.has(at) && caseIntent)}>
                        {at === 'needs-you/overview' && (
                            <NeedsYouPage
                                status={needs.status}
                                read={needs.read}
                                now={now}
                                canClaim={caseworker}
                                officers={officers}
                                canOpenCase={canOpenCase}
                                canOpenInterviews={canOpenInterviews}
                                onOpenLink={openLink}
                                onOpenCase={openCase}
                                onOpenInterviews={() => openPeopleOps('recruitment', { tab: 'interviews' })}
                                onClaim={claim}
                                give={giveCase}
                                owedActs={owedActs}
                                answerTransfer={answerTransfer}
                                onRetry={loadNeeds}
                            />
                        )}
                        {at === 'recruitment/board' && (
                            <RecruitmentPage
                                load={readRecruitment}
                                loadInterviews={loadAllInterviews}
                                act={recruitmentAct}
                                now={now}
                                timeZone={timeZone}
                                can={hasPermission}
                                openings={openings}
                                positionsOf={positionsOf}
                                memberCount={orgMeta?.memberCount}
                                memberLimit={orgMeta?.memberLimit}
                                cooldownDays={cooldownDays}
                                onOpen={openCase}
                                onAdvertise={mayRun('vacancy') ? () => openCreateJobModal() : undefined}
                                placementLists={placementLists}
                                loadDecide={readDecideFacts}
                                onChangeOnboarding={hasPermission('hr:admin') && canOpenConsolePage('people.onboarding', gate) ? () => openConsole('people.onboarding') : undefined}
                                onToast={toast}
                                refreshSignal={caseworkSignal}
                                onFacts={setRecruitmentFacts}
                            />
                        )}
                        {at === 'recruitment/interviews' && currentUser && (
                            <InterviewsPage
                                load={readInterviews}
                                loadSheet={readInterviewSheet}
                                act={peopleOpsAct}
                                viewerId={currentUser.id}
                                can={hasPermission}
                                now={now}
                                timeZone={timeZone}
                                protocolOf={protocolOf}
                                nameOf={nameOf}
                                onSchedule={hasPermission('hr:recruiter') ? () => openScheduleInterviewModal() : undefined}
                                onReschedule={reschedule}
                                onDelete={hasPermission('hr:manager') ? deleteInterview : undefined}
                                refreshSignal={caseworkSignal}
                            />
                        )}
                        {at === 'recruitment/templates' && <ProtocolsMoved />}
                        {at === 'casework/cases' && (
                            <CaseworkRegister
                                load={readCaseworkPage}
                                now={now}
                                canOpen={(row: CaseListRow) => canOpenCase(row.id)}
                                onOpen={(row: CaseListRow) => openCase(row.id)}
                                onOpenWithheld={withheldFileOffersAct(hasPermission) ? openCase : undefined}
                                act={peopleOpsAct}
                                onOverridden={(id, handle) => openCase(id ?? handle)}
                                refreshSignal={caseworkSignal}
                                onFacts={setCaseworkFacts}
                            />
                        )}
                        {at === 'onboarding/probation' && (
                            <OnboardingPage load={readOnboardingPage} now={now} refreshSignal={caseworkSignal} onFacts={setOnboardingFacts} />
                        )}
                        {at === 'openings/openings' && (
                            <OpeningsPage
                                load={readOpenings}
                                loadMine={readMyApplications}
                                act={peopleOpsAct}
                                now={now}
                                names={requirementNames}
                                can={hasPermission}
                                onEdit={hasPermission('hr:manager') ? (job) => openCreateJobModal(job) : undefined}
                                onToast={toast}
                                confirm={confirm}
                                refreshKey={openingsKey}
                                noHandle={hasNoHandle(currentUser?.rsiHandle)}
                                onFacts={setOpeningFacts}
                                onOpenCourse={openAcademy ? (id) => openAcademy(null, { record: { kind: 'course', id } }) : undefined}
                                nominees={nominees}
                                onSetAdvertising={canOpenConsolePage('structure.positions', gate) ? () => openConsole('structure.positions') : undefined}
                            />
                        )}
                        {at === 'openings/manage' && <AdminJobsTab />}
                        {at === 'openings/my-applications' && <MyApplicationsTab />}
                        {at === 'openings/my-transfers' && <MyTransfersTab />}
                        {at === 'openings/my-unit' && <OwnUnitPage />}
                        {page === 'manage' && isManageFilter(tab) && <ManagePeoplePage filter={tab} filters={manageFilters} onFilter={onManageFilter} onKeyFilter={onManageKeyFilter} />}
                    </div>
                </PageBody>
            </div>

            {mayRun('applicant') && (
                <AddApplicantSheet
                    open={addingApplicant}
                    openings={openings}
                    act={peopleOpsAct}
                    onClose={() => setAddingApplicant(false)}
                    onDone={() => {
                        setAddingApplicant(false);
                        toast('Applicant added.', 'success');
                        setCaseworkSignal((n) => n + 1);
                        if (page !== 'recruitment') openPeopleOps('recruitment', { tab: 'board' });
                    }}
                />
            )}
            {mayRun('case') && (
                <OpenCaseSheet
                    open={openingCase}
                    onClose={() => setOpeningCase(false)}
                    members={caseMembers}
                    levels={securityClearances}
                    units={hasPermission('hr:manager') ? units : undefined}
                    onOpened={() => {
                        setOpeningCase(false);
                        addToast('Case opened.', null, '', { variant: 'success' });
                        if (needsYouRead) loadNeeds();
                        setCaseworkSignal((n) => n + 1);
                        if (page !== 'casework') openPeopleOps('casework', { tab: 'cases' });
                    }}
                />
            )}
        </div>
    );
};

export default PeopleOpsView;
