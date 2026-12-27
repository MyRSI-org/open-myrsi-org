import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useAuth } from '../../../../contexts/AuthContext';
import { useData } from '../../../../contexts/DataContext';
import apiService from '../../../../services/apiService';
import { useNavigation } from '../../../../contexts/NavigationContext';
import { useViewGateContext } from '../../../../hooks/useJumpTo';
import { isClientTier } from '../../../../lib/clientTier';
import { ACADEMY_VIEW, formatAddress, type AcademyPage } from '../../../../lib/addressable';
import { ACADEMY_NAV, academyPageOfDef, visibleActions, visibleSections, type AcademyAct } from '../../../../lib/moduleNav';
import { ActionButton, ModuleHeader, PageBar, TabStrip, type ModuleSection } from '../../../shared/ui';
import { useScrollResetOn } from '../../../shared/ui/surface/useScrollResetOn';
import PageBody from '../../../shared/ui/surface/PageBody';
import LearningPage from '../learning/LearningPage';
import CataloguePage from '../learning/CataloguePage';
import CoursePage from '../course/CoursePage';
import EnrolmentPlayer from '../player/EnrolmentPlayer';
import CoursesPage from '../courses/CoursesPage';
import CourseWorkspace from '../workspace/CourseWorkspace';
import RunsPage from '../runs/RunsPage';
import RunRecord from '../runs/RunRecord';
import InstructionPage from '../instruction/InstructionPage';
import SignOffPage from '../signoff/SignOffPage';
import RecordsPage from '../records/RecordsPage';
import TrainingRecordPage from '../transcript/TrainingRecord';
import { coursesQuery, landCoursesPage } from '../courses/coursesModel';
import { ACADEMY_PAGES_BUILT, ACADEMY_UPDATE_EVENT, academyRecordBuilt, interimTabsOf, resolveAcademyPlace, storedAcademyPlace, type AcademyV15Tab } from './academyShellModel';

/** The v15 hub kept its tab here; read once as its page (a walk-in), then removed. */
const STORED_TAB_KEY = 'academy_active_tab';
const readStoredTab = () => {
    try {
        return storedAcademyPlace(localStorage.getItem(STORED_TAB_KEY));
    } catch {
        return null;
    }
};

/**
 * A Learning Manager's courses waiting on sign-off, the exact in-review partition of `academy_courses` (a manager's reach is
 * every course), read on the way in and again on each `academy_update` (the relay). Undefined while unread or when the read
 * failed: the tab then draws no count, never a 0 it could not tell.
 */
function useInReviewCount(on: boolean): number | undefined {
    const [count, setCount] = useState<number | undefined>(undefined);
    useEffect(() => {
        if (!on) return;
        let live = true;
        // Only the newest read lands: an older answer arriving after a newer one never draws a stale count.
        let seq = 0;
        const read = () => {
            const mine = ++seq;
            apiService.getStateSubset(coursesQuery({ q: '', stage: 'all', access: null, sort: 'title' }, 1, null)).then(
                (raw) => { if (live && mine === seq) setCount(landCoursesPage(raw)?.counts.review); },
                () => { if (live && mine === seq) setCount(undefined); },
            );
        };
        read();
        window.addEventListener(ACADEMY_UPDATE_EVENT, read);
        return () => { live = false; window.removeEventListener(ACADEMY_UPDATE_EVENT, read); };
    }, [on]);
    return on ? count : undefined;
}

/**
 * The Academy, one view with pages (it left the tab modules). The header is the kit ModuleHeader, as People Ops and
 * Intelligence: the graduation cap, "Academy" as the page's h1, the hub's facts, and the sections this viewer may open
 * (lib/moduleNav.ts ACADEMY_NAV: Learning for every member, Teaching on academy:instruct, Oversight on academy:manage;
 * hidden, never greyed; never a Client). A section's pages are page tabs; a member has one section, so page tabs only.
 *
 * Every page has an address (`?view=academy&page=…`, lib/addressable.ts). The bare view is the viewer's landing (a Learning
 * Manager on Sign-off, an instructor on Instruction, everyone else on Learning), never written itself: the shell names it,
 * and that write carries the walk-in's push. A page this viewer cannot open, an old tab word and a record whose page has not
 * landed are corrected in place: replaced, never pushed. The v15 hub's stored tab is read once as its page, then removed.
 *
 * Learning and the Catalogue are their v16 pages (each reads its own subset, `academy_learning` and `academy_catalogue`,
 * where it is drawn). Courses is its v16 page (New course is the header's one verb there, the form on the page) and a
 * course with a phase is its workspace (a record page). Runs is its v16 page and a run its record (`academy_runs`,
 * `academy_run`; the reader decides who opens a run); Instruction and Sign-off are theirs (`academy_instruction`,
 * `academy_signoff`). Records is its v16 page and a member's training record its record (`academy_records`,
 * `academy_transcript`; the reader decides who opens a training record). Every v15 tab reads as its v16 page
 * (academyShellModel.ts), so none is out of reach. One strip per page: the page tabs.
 */
const AcademyView: React.FC = () => {
    const { currentUser, hasPermission } = useAuth();
    const { orgMeta } = useData();
    const { academyPage, academyRecord, academyAct, openAcademy, replaceAcademy, clearAcademyAct } = useNavigation();
    const gate = useViewGateContext();
    const isClient = isClientTier(currentUser, orgMeta);

    const sections = useMemo(() => visibleSections(ACADEMY_NAV, gate), [gate]);
    const acts = useMemo(() => visibleActions(ACADEMY_NAV, gate), [gate]);
    const canManage = hasPermission('academy:manage');
    // hasPermission is ladder-aware: academy:manage satisfies academy:instruct, restated so the rule reads whole.
    const canViewStaff = hasPermission('academy:instruct') || canManage;

    // The v15 hub's stored tab: a walk-in opens it once, as its page, and the key goes.
    const [stored, setStored] = useState(readStoredTab);
    useEffect(() => { try { localStorage.removeItem(STORED_TAB_KEY); } catch { /* blocked storage: it steers nothing anyway */ } }, []);
    const named: AcademyPage | null = academyPage ?? (academyRecord === null ? stored?.page ?? null : null);
    const place = isClient ? null : resolveAcademyPlace(sections, named);
    const recordShown = academyRecord !== null && academyRecordBuilt(academyRecord);

    // Corrections, replaced in place: the landing named, a page this viewer cannot open, an old word, a record whose page
    // has not landed (it opens its kind's page, and the address says that page).
    const placePage = place?.page ?? null;
    useEffect(() => {
        if (placePage === null || recordShown) return;
        if (placePage !== academyPage || academyRecord !== null) replaceAcademy(placePage);
    }, [placePage, recordShown, academyPage, academyRecord, replaceAcademy]);
    // Once a page is named the stored tab has done its one job.
    if (stored !== null && academyPage !== null) setStored(null);

    // ⌘K's New course: it opens Courses, then the form, only where the viewer may start one; the name goes either way.
    const mayRun = useCallback((act: AcademyAct) => acts.some((a) => a.key === act), [acts]);
    const [startCreating, setStartCreating] = useState(false);
    const [seenAct, setSeenAct] = useState<AcademyAct | null>(null);
    if (academyAct !== seenAct) {
        setSeenAct(academyAct);
        if (academyAct === 'course' && !isClient && mayRun('course')) setStartCreating(true);
    }
    useEffect(() => { if (academyAct !== null) clearAcademyAct(); }, [academyAct, clearAcademyAct]);
    const startTaken = useCallback(() => setStartCreating(false), [setStartCreating]);
    if (startCreating && placePage !== 'courses') setStartCreating(false);

    // The page's own screen, or the one v15 body its old tab id reads as until that screen lands. The address names
    // the page and nothing else picks the body: no stored tab steers one.
    const page = place?.page ?? null;
    const built = page !== null && ACADEMY_PAGES_BUILT.has(page);
    const v15Tab: AcademyV15Tab | null = page !== null && !built ? interimTabsOf(page)[0] ?? null : null;

    // Every page reads its own subset; the shell reads one count, a Learning Manager's courses in review.
    const pendingApprovals = useInReviewCount(!isClient && canManage);
    // The shell's scroller opens each page at its top, and a Back lands where the reader was (the body below is keyed the same).
    const scrollerRef = useRef<HTMLDivElement>(null);
    useScrollResetOn(scrollerRef, page === null ? null : `academy/${page}/${v15Tab ?? ''}`);

    if (place === null || page === null) {
        return (
            <div className="h-full flex flex-col bg-ground" data-testid="academy-view">
                <PageBar icon={ACADEMY_NAV.icon} crumbs={[{ label: ACADEMY_NAV.label }]} />
                <p className="px-4 py-14 sm:px-6 text-[15px] font-semibold text-ink" data-testid="academy-refused">{"You don't have access to the Academy."}</p>
            </div>
        );
    }

    // A record whose screen has landed (the course page, the player) is a record page: the kit PageBar, crumbs only.
    if (recordShown && academyRecord !== null) {
        return (
            <div className="h-full flex flex-col overflow-hidden bg-ground" data-testid="academy-view" data-academy-record={academyRecord.kind}>
                {academyRecord.kind === 'course' && academyRecord.phase === undefined && <CoursePage key={academyRecord.id} id={academyRecord.id} />}
                {academyRecord.kind === 'course' && academyRecord.phase !== undefined && <CourseWorkspace key={academyRecord.id} id={academyRecord.id} phase={academyRecord.phase} />}
                {academyRecord.kind === 'enrolment' && <EnrolmentPlayer key={academyRecord.id} id={academyRecord.id} />}
                {academyRecord.kind === 'run' && <RunRecord key={academyRecord.id} id={academyRecord.id} tab={academyRecord.tab} />}
                {academyRecord.kind === 'member' && <TrainingRecordPage key={academyRecord.id} id={academyRecord.id} />}
            </div>
        );
    }

    // What waits on a page: for a Learning Manager, courses waiting on sign-off.
    const counts: Partial<Record<AcademyPage, number>> = canManage && pendingApprovals !== undefined ? { signoff: pendingApprovals } : {};
    const urgent: ReadonlySet<AcademyPage> = new Set<AcademyPage>(['signoff']);
    const pageLabel = place.section.pages.find((p) => academyPageOfDef(p) === page)?.label ?? ACADEMY_NAV.label;
    const items: ModuleSection[] = sections.map((s) => {
        const pages = s.pages.map(academyPageOfDef).filter((p): p is AcademyPage => p !== null);
        const first = pages[0] ?? 'learning';
        const count = pages.reduce((n, p) => n + Math.max(0, counts[p] ?? 0), 0);
        return {
            // A lone section draws no row: the header names it beside the title, so it names the page open (a member's
            // Learning section holds a Learning page; on Catalogue the header says Catalogue, never Learning).
            key: s.key, label: sections.length === 1 ? pageLabel : s.label, icon: s.icon, purpose: s.purpose,
            count: count > 0 ? count : null,
            urgent: pages.some((p) => urgent.has(p) && (counts[p] ?? 0) > 0),
            current: s.key === place.section.key,
            onSelect: () => openAcademy(first),
            href: formatAddress('/', { view: ACADEMY_VIEW, academyPage: first }),
        };
    });
    const pageTabs = place.section.pages.length > 1
        ? place.section.pages.map((p) => {
            const key = academyPageOfDef(p) ?? 'learning';
            const n = counts[key] ?? 0;
            return n > 0 ? { key, label: p.label, badge: n, ...(urgent.has(key) ? { tone: 'warn' as const } : {}) } : { key, label: p.label };
        })
        : null;

    return (
        <div className="h-full flex flex-col overflow-hidden bg-ground" data-testid="academy-view" data-academy-page={page}>
            <ModuleHeader
                icon={ACADEMY_NAV.icon}
                title={ACADEMY_NAV.label}
                sectionsLabel={ACADEMY_NAV.label}
                sections={items}
                actions={page === 'courses' && canViewStaff && mayRun('course') ? (
                    <ActionButton variant="primary" size="md" className="max-md:min-h-11" data-testid="academy-new-course" icon={<i className="fa-solid fa-plus" aria-hidden="true" />} onClick={() => setStartCreating(true)}>
                        New course
                    </ActionButton>
                ) : undefined}
            />

            <div ref={scrollerRef} className="flex-1 min-h-0 min-w-0 overflow-y-auto overflow-x-hidden custom-scrollbar px-4 py-4 md:px-8 md:py-5" data-shell-scroller="">
                <PageBody gutter={false}>
                    {pageTabs && <TabStrip items={pageTabs} value={page} onChange={(k) => openAcademy(k as AcademyPage)} className="mb-5" aria-label={`${place.section.label} pages`} />}
                    <div key={`${page}/${v15Tab ?? ''}`} className="animate-rise" data-academy-body={v15Tab ?? page}>
                        {built && page === 'learning' && <LearningPage />}
                        {built && page === 'catalogue' && <CataloguePage />}
                        {built && page === 'courses' && canViewStaff && <CoursesPage creating={startCreating} onCreatingDone={startTaken} />}
                        {built && page === 'runs' && canViewStaff && <RunsPage />}
                        {built && page === 'instruction' && canViewStaff && <InstructionPage />}
                        {built && page === 'signoff' && canManage && <SignOffPage />}
                        {built && page === 'records' && canManage && <RecordsPage />}
                    </div>
                </PageBody>
            </div>
        </div>
    );
};

export default AcademyView;
