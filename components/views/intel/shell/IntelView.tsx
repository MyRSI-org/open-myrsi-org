import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useAuth } from '../../../../contexts/AuthContext';
import { useData } from '../../../../contexts/DataContext';
import { useIsFetching } from '../../../../contexts/useIsFetching';
import { ACTIVE_BULLETINS_UNREAD, useIntel } from '../../../../contexts/IntelContext';
import { useNavigation } from '../../../../contexts/NavigationContext';
import { useNotification } from '../../../../contexts/NotificationContext';
import { useViewGateContext } from '../../../../hooks/useJumpTo';
import { isClientTier } from '../../../../lib/clientTier';
import { withViewTransition } from '../../../../lib/motion';
import { formatAddress, isIntelSubjectTab, type IntelPage } from '../../../../lib/addressable';
import type { IntelSubjectRef } from '../../../../lib/intelReads';
import { INTEL_NAV, visibleActions, visibleSections, type IntelAct } from '../../../../lib/moduleNav';
import { ActionButton, ModuleHeader, PageBar, TabStrip, type BarFacet, type FacetMenuProps, type HeaderAct, type ModuleSection } from '../../../shared/ui';
import { useScrollResetOn } from '../../../shared/ui/surface/useScrollResetOn';
import type { OverrideAccess } from '../OverrideDialog';
import { MetaFacts } from '../../../shared/nav/TabModuleNav';
import IntelIndex from '../IntelIndex';
import WatchBoard from '../WatchBoard';
import IntelPlaces from '../IntelPlaces';
import SubjectFile from '../SubjectFile';
import { FilerQuestions } from '../RecordQuestions';
import FilerReports from '../FilerReports';
import AdvisoriesPage from '../advisories/AdvisoriesPage';
import AdvisoryModal from '../advisories/AdvisoryModal';
import BulletinsPage from '../bulletins/BulletinsPage';
import RaiseBulletinModal, { type RaisedAt } from '../bulletins/RaiseBulletinModal';
import CollectionPage from '../collection/CollectionPage';
import LogSightingModal from '../collection/LogSightingModal';
import PostTaskModal, { type EyesContext } from '../collection/PostTaskModal';
import FileReportModal, { type FileTaskContext } from '../file/FileReportModal';
import type { FileAbout } from '../file/subjectPick';
import ReviewQueuePage from '../queue/ReviewQueuePage';
import SourcesPage from '../sources/SourcesPage';
import { readIntel, useIntelRefresh } from '../intelClient';
import IntelMarking from './IntelMarking';
import { NO_INDEX_FILTER, SUBJECT_TABS_BUILT, landingOf, subjectTabOf, type IndexFilter, type IntelLanding } from '../intelScreensModel';
import { cx } from '../../../shared/ui/surface/cx';
import { useHandleOpen } from './useHandleOpen';
import { useIndexFigures } from './useIndexFigures';
import { INTEL_PAGE_FRAME, SHOW_ADVISORIES, SHOW_FACET, SHOW_REPORTS, grouped, intelPageOf, liveBulletinCount, primaryAct, readingMarking, resolveIntelPage } from './intelShellModel';
import PageBody from '../../../shared/ui/surface/PageBody';

/**
 * Intelligence, one view with pages. The module header is the kit ModuleHeader, as Finances, Fleet and Government: the eye,
 * "Intelligence" as the page's h1, two facts (records and hostile subjects), the sections this viewer may open
 * (lib/moduleNav.ts INTEL_NAV: Index, Bulletins, Review queue, Collection and Sources, each on its gate, hidden never
 * greyed, never a Client; the queue's count is urgent), one primary flow (File report, or Issue advisory on the advisories
 * or for a viewer who cannot file) and the others in `more` (Raise bulletin, Issue advisory, Post a task, Log sighting),
 * each on the permission its flow is written on. Above the header sits the reader's classification marking.
 *
 * The Index section has two pages, the v16 Index of subjects (IntelIndex, 1a) and the watch board (WatchBoard, 1b, `page=watch`), switched by the
 * page tabs above both (one place, a history step); the org's landing (the features record's `intel.defaultView`, set on Admin › Modules) picks which
 * the bare address opens on arrival. A subject's address (`&subject=<uuid>&tab=assessment|record|ai`, a tab switch a history step) opens its file
 * (SubjectFile, 12a), a record page whose crumbs replace the header; a tab not built yet lands on the assessment, replaced. A v15 way in by handle (a
 * search result, a request, a report card: `viewDossier`) is found on the Index and opened by its id, the handle never in the address. The Index's
 * advisory filter (`has=advisory`, where the v15 Caution Notes view lands) is the standing advisories, joined to the Index by ONE pill, "Show". The
 * Index, the watch board and a file read on intel:view: a filer who may only file (intel:create) gets a page that offers File report instead of reads
 * that could never load.
 *
 * Every page has an address (`?view=intel&page=…`, lib/addressable.ts); a page this viewer cannot open, the advisory
 * filter for a viewer who cannot read advisories, and an old address are corrected in place (replaced, never pushed).
 */
const IntelView: React.FC = () => {
    const { currentUser, hasPermission } = useAuth();
    const { orgMeta } = useData();
    const intelSyncing = useIsFetching('intel');
    const { activeBulletins } = useIntel();
    const { intelPage, intelSubject, intelSubjectTab, intelHas, intelPlace, intelBulletinsTab, intelAct, intelLanding, openIntel, replaceIntel, clearIntelAct, openWiki } = useNavigation();
    const { addToast } = useNotification();
    const gate = useViewGateContext();
    const isClient = isClientTier(currentUser, orgMeta);

    const sections = useMemo(() => visibleSections(INTEL_NAV, gate), [gate]);
    const acts = useMemo(() => visibleActions(INTEL_NAV, gate), [gate]);
    const here = resolveIntelPage(sections, intelPage);
    const page: IntelPage = (here && intelPageOf(here.page)) ?? 'index';
    // Advisories are read on intel:view.
    const seesAdvisories = hasPermission('intel:view');
    const advisory = page === 'index' && intelHas === 'advisory' && seesAdvisories;
    // A subject's file reads on intel:view (`intel_subject`); a filer who may only file opens no file.
    const readsFiles = hasPermission('intel:view');
    const subject = intelSubject !== null && readsFiles ? intelSubject : null;
    const subjectTab = subjectTabOf(intelSubjectTab);
    const [dialog, setDialog] = useState<IntelDialog | null>(null);

    // The review queue's count rides its section, urgent (it is owed work): exact, or no figure at all when it could not
    // be read. Read only for a viewer the queue is offered to, and again when Intelligence changes.
    const queueOffered = sections.some((s) => s.key === 'queue');
    const [queueCount, setQueueCount] = useState<number | null>(null);
    const [queueNonce, setQueueNonce] = useState(0);
    const recountQueue = useCallback(() => setQueueNonce((n) => n + 1), []);
    useIntelRefresh(recountQueue, 'intel');
    useEffect(() => {
        if (!queueOffered || isClient) return;
        let live = true;
        readIntel<{ intelQueueCount?: number | null }>('intel_queue_count').then(
            (d) => { if (live) setQueueCount(typeof d.intelQueueCount === 'number' ? d.intelQueueCount : null); },
            () => { if (live) setQueueCount(null); },
        );
        return () => { live = false; };
    }, [queueOffered, isClient, queueNonce]);
    const shownQueueCount = queueOffered && !isClient ? queueCount : null;

    // The Index's own figures, read while Intelligence is open by a reader of its files: the header's two facts and the hub's
    // This week, one read for both.
    const figuresRead = useIndexFigures(readsFiles && !isClient);
    const figures = figuresRead.figures;

    // The Index's filters are the shell's, so a file opened from the Index comes back to the same list.
    const [indexFilter, setIndexFilter] = useState<IndexFilter>(NO_INDEX_FILTER);
    // The place filter rides in the address (`place=`: By place opens the Index on it, and a refresh or Back keeps it), so
    // the Index's filter is the shell's with the address's place; a change of place replaces the entry, as a filter does.
    const shownFilter = useMemo<IndexFilter>(() => ({ ...indexFilter, place: intelPlace }), [indexFilter, intelPlace]);
    const shownFilterRef = useRef(shownFilter);
    useLayoutEffect(() => { shownFilterRef.current = shownFilter; });
    const setShownFilter = useCallback<React.Dispatch<React.SetStateAction<IndexFilter>>>((next) => {
        const current = shownFilterRef.current;
        const value = typeof next === 'function' ? next(current) : next;
        shownFilterRef.current = value;
        setIndexFilter(value);
        if (value.place !== current.place) replaceIntel('index', { place: value.place });
    }, [replaceIntel]);
    // The last place the Index was filtered to, so the file's crumb back to the Index comes back to the same list.
    const lastPlaceRef = useRef<number | null>(null);
    // The Index and the watch board are the Index section's two pages (`page=watch`): one strip of page tabs above both,
    // in the same place whichever is open, and a switch is a history step. The org's landing (features.intel.
    // defaultView, Admin › Modules) is where the bare address opens, the one that names no page (walking in, a link that
    // names none): the watch board, replaced in place. A chosen Index is `page=index`, so a refresh or Back keeps it.
    const landing = landingOf((orgMeta?.features as Record<string, unknown> | undefined)?.intel);

    // Corrections, replaced in place: a page this viewer cannot open, a filter they cannot see, a file they cannot read, a
    // file tab not built yet.
    useEffect(() => {
        if (isClient || sections.length === 0) return;
        if (intelSubject !== null) {
            if (!readsFiles) replaceIntel('index');
            else if (intelSubjectTab !== null && (!isIntelSubjectTab(intelSubjectTab) || !(SUBJECT_TABS_BUILT as readonly string[]).includes(intelSubjectTab))) {
                replaceIntel('index', { subject: intelSubject });
            }
            return;
        }
        // The Bulletins page's Advisories tab is dropped (a move that names none) for a viewer who cannot read advisories.
        const tabDropped = intelBulletinsTab === 'advisories' && !(page === 'bulletins' && seesAdvisories);
        if (page !== intelPage || (intelHas !== null && !advisory) || tabDropped) replaceIntel(page, { has: advisory ? 'advisory' : null });
    }, [isClient, sections.length, intelSubject, intelSubjectTab, readsFiles, page, intelPage, intelHas, advisory, seesAdvisories, intelBulletinsTab, replaceIntel]);
    // The Bulletins page's tab is the address's: a click is a history step, the arrow keys replace the entry.
    const onBulletinsTab = useCallback((tab: 'advisories' | null, how: 'click' | 'key') => {
        (how === 'key' ? replaceIntel : openIntel)('bulletins', { bulletinsTab: tab });
    }, [openIntel, replaceIntel]);

    // A v15 way in by handle (viewDossier, the Diplomacy event) finds the subject on the Index and opens it by id.
    const openSubject = useCallback((id: string) => openIntel('index', { subject: id }), [openIntel]);
    useHandleOpen({
        enabled: !isClient && sections.length > 0 && readsFiles,
        onFound: (id) => replaceIntel('index', { subject: id }),
        onMissing: (handle) => {
            setIndexFilter({ ...NO_INDEX_FILTER, q: handle });
            replaceIntel('index');
            addToast('No file on that handle yet', <i className="fa-solid fa-folder-open" />, '', { variant: 'info', description: 'The Index is searched for it instead.' });
        },
        onFailed: () => addToast("Couldn't look that handle up", <i className="fa-solid fa-triangle-exclamation" />, '', { variant: 'error', description: 'Search the Index for it.' }),
    });

    // The flows the header offers, each on its own gate (INTEL_NAV.actions: hidden, never greyed).
    const run = useCallback((act: IntelAct) => setDialog({ kind: act }), []);
    const mayRun = useCallback((act: string) => acts.some((a) => a.key === act), [acts]);

    // ⌘K named a flow: it opens once Intelligence is on screen, only where the header would offer it, and the address lets
    // it go. Opened as the render notices the new name (never an effect's setState), so it runs once per naming.
    const [seenAct, setSeenAct] = useState<IntelAct | null>(null);
    if (intelAct !== seenAct) {
        setSeenAct(intelAct);
        if (intelAct !== null && !isClient && mayRun(intelAct)) run(intelAct);
    }
    useEffect(() => { if (intelAct !== null) clearIntelAct(); }, [intelAct, clearIntelAct]);
    // The landing (see the Index section above): placed after the flows so the header's memoised acts stay compiled. Only
    // the address that names no page lands; the replace names the board, so it lands once.
    const boardOffered = here?.section.pages.some((p) => intelPageOf(p) === 'watch') ?? false;
    // The Index's place, kept while the Index is open, for the file's crumb back to it.
    useEffect(() => { if (subject === null && page === 'index' && !advisory) lastPlaceRef.current = intelPlace; }, [subject, page, advisory, intelPlace]);
    const landOnBoard = landing === 'watch' && intelLanding && intelPage === 'index' && intelHas === null && intelSubject === null && boardOffered && !isClient;
    useEffect(() => { if (landOnBoard) replaceIntel('watch'); }, [landOnBoard, replaceIntel]);
    const view: IntelLanding | 'places' = page === 'places' ? 'places' : page === 'watch' || (landOnBoard && page === 'index') ? 'watch' : 'index';

    // The live bulletins this viewer clears (the v15 board's own filter); null until the server has sent them.
    const liveBulletins = useMemo(
        () => liveBulletinCount(activeBulletins === ACTIVE_BULLETINS_UNREAD ? null : activeBulletins, currentUser),
        [activeBulletins, currentUser],
    );
    // The pages' scroller opens each page at its top, and a Back lands where the reader was (the body inside is keyed the same).
    const scrollerRef = useRef<HTMLDivElement>(null);
    useScrollResetOn(scrollerRef, `intel/${advisory ? 'advisory' : page}`);

    if (isClient || sections.length === 0) {
        return (
            <div className="h-full flex flex-col bg-ground" data-testid="intel-view" data-capture-view="classified">
                <PageBar icon={INTEL_NAV.icon} crumbs={[{ label: INTEL_NAV.label }]} />
                <p className="px-4 py-14 sm:px-6 text-[15px] font-semibold text-ink" data-testid="intel-refused">{"You can't open Intelligence."}</p>
            </div>
        );
    }

    const marking = <IntelMarking marking={readingMarking(currentUser)} />;
    // ONE switch between the subjects and the advisories (where the v15 Caution Notes board went): a pill on the Index's
    // own filter row and on the board's bar. On the board it rests on the advisories; "Reports" goes back. A filter change
    // replaces the entry (it is not a place of its own) and the body crosses over as one page transition.
    const show = (v: string | number | null) => withViewTransition(() => replaceIntel('index', { has: v === SHOW_ADVISORIES ? 'advisory' : null }));
    const showMenu = (onBoard: boolean): FacetMenuProps<string | number> => ({
        name: SHOW_FACET,
        icon: 'fa-triangle-exclamation',
        value: onBoard ? SHOW_ADVISORIES : null,
        defaultValue: onBoard ? SHOW_ADVISORIES : null,
        anyLabel: SHOW_REPORTS,
        options: [{ value: SHOW_ADVISORIES, label: 'Advisories (formerly caution notes)' }],
        onChange: show,
    });
    const boardFacets: BarFacet[] = [{ key: 'show', ...showMenu(true) }];

    const items: ModuleSection[] = sections.map((s) => {
        const first = intelPageOf(s.pages[0]) ?? 'index';
        return {
            key: s.key, label: s.label, icon: s.icon, purpose: s.purpose,
            // Live bulletins ride their section, quiet: nobody owes them anything.
            count: s.key === 'bulletins' && liveBulletins !== null && liveBulletins > 0 ? liveBulletins
                : s.key === 'queue' && shownQueueCount !== null && shownQueueCount > 0 ? shownQueueCount : null,
            countWord: s.key === 'bulletins' ? 'live' : s.key === 'queue' ? 'waiting' : undefined,
            // What waits for review is owed work: its count is urgent.
            urgent: s.key === 'queue' ? true : undefined,
            current: here?.section.key === s.key,
            onSelect: () => openIntel(first),
            href: formatAddress('/', { view: 'intel', intelPage: first }),
        };
    });
    const primary = primaryAct(acts.map((a) => a.key), advisory);
    const primaryDef = primary ? acts.find((a) => a.key === primary) : undefined;
    const more: HeaderAct[] = acts.filter((a) => a.key !== primary).map((a) => ({
        key: a.key, label: a.label, icon: a.icon, onSelect: () => run(a.key as IntelAct), testId: `intel-act-${a.key}`,
    }));
    const hasSection = (key: string) => sections.some((s) => s.key === key);
    const onQueue = hasSection('queue') ? () => openIntel('queue') : null;
    const onBulletins = hasSection('bulletins') ? () => openIntel('bulletins') : null;
    // The watch board's advisories due for review open the Index on its Advisory facet (an intel:view read).
    const onReviewsDue = () => { setIndexFilter({ ...NO_INDEX_FILTER, advisory: true }); openIntel('index'); };
    // The hub's ways back into the Index section: a figure narrows the Index as its own card does; every open advisory is the
    // Index's advisory filter (an intel:view read); By place where the section offers it.
    const onIndexNarrowed = (narrow: Partial<IndexFilter>) => { setIndexFilter({ ...NO_INDEX_FILTER, ...narrow }); openIntel('index'); };
    const onAllAdvisories = seesAdvisories ? () => openIntel('index', { has: 'advisory' }) : null;
    const onFile = mayRun('file') ? () => run('file') : null;
    // Raised from a subject's file, the form opens on that subject.
    const onBulletin = mayRun('bulletin') ? (about: IntelSubjectRef) => setDialog({ kind: 'bulletin', subject: about }) : null;
    // The queue's own gate (its read and its acts): the Index's Awaiting acceptance opens it, so it is drawn on the same one.
    const verifier = hasPermission('intel:verify');
    const board = hasPermission('request:dispatch') || hasPermission('request:triage');
    // An officer's Override with a reason (intel:verify), at their own clearance and below; intel:manage at every level.
    const override: OverrideAccess | null = hasPermission('intel:verify')
        ? { maxLevel: hasPermission('intel:manage') ? Number.MAX_SAFE_INTEGER : currentUser?.clearanceLevel?.level ?? 0 }
        : null;
    // The Index section's two pages; its advisory filter is the Index page's own, so the strip stays above it too.
    const onIndexSection = subject === null && (page === 'index' || page === 'watch' || page === 'places');
    const onIndexView = onIndexSection && !advisory;
    const toBoardPage = (k: string): IntelPage => (k === 'watch' ? 'watch' : k === 'places' ? 'places' : 'index');
    const boardTabs = onIndexSection && readsFiles && here && here.section.pages.length > 1
        ? here.section.pages.map((p) => ({ key: intelPageOf(p) ?? 'index', label: p.label }))
        : null;
    const onPlaces = here?.section.pages.some((p) => intelPageOf(p) === 'places') ? () => openIntel('places') : null;

    return (
        <div className="h-full flex flex-col overflow-hidden bg-ground" data-testid="intel-view" data-capture-view="classified" data-intel-page={page} data-intel-has={advisory ? 'advisory' : undefined} data-intel-subject={subject ?? undefined} data-intel-index-view={onIndexView ? view : undefined}>
            {marking}
            {subject === null && <ModuleHeader
                icon={INTEL_NAV.icon}
                title={INTEL_NAV.label}
                sectionsLabel={INTEL_NAV.label}
                sections={items}
                meta={(
                    // Two facts, by worth (the server's org-wide counts; none is claimed before they arrive, and a 0 hostile is
                    // left out); live bulletins are counted on their tab. Syncing leads while a read runs, so it is never the
                    // fact a narrow header drops.
                    <MetaFacts parts={[
                        intelSyncing && 'Syncing',
                        figures !== null && figures.records !== null && `${grouped(figures.records)} ${figures.records === 1 ? 'record' : 'records'}`,
                        figures !== null && figures.hostile > 0 ? { text: `${grouped(figures.hostile)} hostile`, tone: 'risk' as const } : null,
                    ]} />
                )}
                more={more.length > 0 ? more : undefined}
                actions={primaryDef ? (
                    <ActionButton variant="primary" size="sm" className="max-md:min-h-11" icon={<i className={`fa-solid ${primaryDef.icon} text-[11px]`} aria-hidden="true" />} onClick={() => run(primaryDef.key as IntelAct)} data-testid={`intel-act-${primaryDef.key}`}>
                        {primaryDef.label}
                    </ActionButton>
                ) : undefined}
            />}

            <div className="flex-1 min-h-0" data-intel-body="">
                {subject !== null && (
                    <SubjectFile
                        key={subject}
                        id={subject}
                        tab={subjectTab}
                        onTab={(t) => openIntel('index', { subject, tab: t === 'assessment' ? null : t })}
                        onTabReplace={(t) => replaceIntel('index', { subject, tab: t === 'assessment' ? null : t })}
                        onIndex={() => openIntel('index', { place: lastPlaceRef.current })}
                        onTag={(tag) => { setIndexFilter({ ...NO_INDEX_FILTER, q: `#${tag}` }); openIntel('index'); }}
                        canWatch={readsFiles}
                        canManage={hasPermission('intel:manage')}
                        canCreate={hasPermission('intel:create')}
                        canDeleteAdvisories={hasPermission('intel:manage') && hasPermission('warrant:manage')}
                        canReopen={hasPermission('intel:verify')}
                        onFile={onFile ? (about) => setDialog({ kind: 'file', about }) : null}
                        onBulletin={onBulletin}
                        canIssueAdvisory={mayRun('advisory')}
                        override={override}
                        onOpenWikiPage={(pageId) => openWiki('home', { page: pageId })}
                    />
                )}
                {onIndexView && !readsFiles && <FilerPage onFile={onFile} files={hasPermission('intel:create')} moved={queueNonce} />}
                {onIndexSection && readsFiles && (
                    <div className="flex h-full flex-col">
                        {/* The switch between the two pages: the kit's page tabs, in one place above whichever is open. */}
                        {boardTabs && here && (
                            <PageBody className="shrink-0 pt-5" data-intel-page-tabs="">
                                <TabStrip
                                    items={boardTabs}
                                    value={view}
                                    onChange={(k) => openIntel(toBoardPage(k))}
                                    onKeySelect={(k) => replaceIntel(toBoardPage(k))}
                                    aria-label={`${here.section.label} pages`}
                                    data-testid="intel-board-tabs"
                                />
                            </PageBody>
                        )}
                        <div key={advisory ? 'advisory' : view} className="min-h-0 flex-1 animate-rise" data-intel-page-body={advisory ? 'advisory' : view}>
                            {advisory && (
                                <div ref={scrollerRef} className="h-full overflow-y-auto bg-ground" data-shell-scroller="">
                                    <PageBody className={INTEL_PAGE_FRAME}>
                                        <AdvisoriesPage facets={boardFacets} />
                                    </PageBody>
                                </div>
                            )}
                            {!advisory && view === 'index' && (
                                <IntelIndex
                                    filter={shownFilter}
                                    setFilter={setShownFilter}
                                    onOpenSubject={openSubject}
                                    onQueue={onQueue}
                                    onBulletins={onBulletins}
                                    onFile={onFile}
                                    verifier={verifier}
                                    board={board}
                                    lead={seesAdvisories ? { key: 'show', ...showMenu(false) } : null}
                                    override={override}
                                    sources={hasPermission('intel:manage')}
                                />
                            )}
                            {!advisory && view === 'places' && <IntelPlaces onOpenPlace={(key) => openIntel('index', { place: key })} />}
                            {!advisory && view === 'watch' && (
                                <WatchBoard
                                    onOpenSubject={openSubject}
                                    onQueue={onQueue}
                                    onAdvisories={onReviewsDue}
                                    onAllAdvisories={onAllAdvisories}
                                    onBulletins={onBulletins}
                                    onIndex={onIndexNarrowed}
                                    onPlaces={onPlaces}
                                    figures={figuresRead}
                                    verifier={verifier}
                                    reviewer={hasPermission('warrant:manage')}
                                />
                            )}
                        </div>
                    </div>
                )}
                {subject === null && page !== 'index' && (
                    <div ref={scrollerRef} className="h-full overflow-y-auto bg-ground" data-shell-scroller="">
                        <PageBody key={page} className={cx('animate-rise', INTEL_PAGE_FRAME)} data-intel-page-body={page}>
                            {page === 'bulletins' && <BulletinsPage onRaise={mayRun('bulletin') ? () => run('bulletin') : undefined} tab={intelBulletinsTab} onTab={onBulletinsTab} />}
                            {page === 'queue' && <ReviewQueuePage onCounted={recountQueue} onRaiseBulletin={(subject, at) => setDialog({ kind: 'bulletin', subject, at })} onCollection={hasSection('collection') ? () => openIntel('collection') : null} />}
                            {page === 'collection' && (
                                <CollectionPage
                                    onFile={(task) => setDialog({ kind: 'file', task })}
                                    onPostTask={(eyes) => setDialog({ kind: 'task', eyes })}
                                />
                            )}
                            {page === 'sources' && <SourcesPage />}
                        </PageBody>
                    </div>
                )}
            </div>

            {/* The header's flows (and the pages' own doors into them), each mounted only while open. */}
            {dialog?.kind === 'file' && <FileReportModal open task={dialog.task ?? null} about={dialog.about ?? null} onClose={() => setDialog(null)} onFiled={recountQueue} />}
            {dialog?.kind === 'bulletin' && <RaiseBulletinModal open subject={dialog.subject ?? null} at={dialog.at} onClose={() => setDialog(null)} />}
            {dialog?.kind === 'advisory' && <AdvisoryModal open onClose={() => setDialog(null)} />}
            {dialog?.kind === 'task' && <PostTaskModal open eyes={dialog.eyes ?? null} onClose={() => setDialog(null)} />}
            {dialog?.kind === 'sighting' && <LogSightingModal open onClose={() => setDialog(null)} onLogged={recountQueue} />}
        </div>
    );
};

/**
 * A filer's Intelligence (intel:create without intel:view): every read on the Index and the watch board needs intel:view,
 * so they are not mounted; the page offers what this reader can do, File report, and (intel:create) the officers' questions
 * waiting on their own reports with the answer (`intel_my_questions`), then those reports with what came of each
 * (`intel_my_reports`, read again as `moved` changes): where the owed row's and the decision's links land.
 */
function FilerPage({ onFile, files, moved }: { onFile: (() => void) | null; files: boolean; moved: number }) {
    return (
        <div className="h-full overflow-y-auto bg-ground" data-testid="intel-filer" data-capture-view="classified">
            <PageBody className="flex flex-col items-start gap-3 py-10">
                <i className="fa-solid fa-file-shield text-[18px] text-faint" aria-hidden="true" />
                <h2 className="text-[15px] font-semibold text-ink">File what you saw</h2>
                <p className="max-w-[36rem] text-[13.5px] leading-relaxed text-mute">Say who, what happened, where and how sure you are. An intelligence officer takes it from there.</p>
                {onFile && (
                    <ActionButton variant="primary" size="sm" className="max-md:min-h-11" onClick={onFile} icon={<i className="fa-solid fa-file-shield text-[11px]" aria-hidden="true" />} data-testid="intel-filer-file">
                        File report
                    </ActionButton>
                )}
                {files && <FilerQuestions />}
                {files && <FilerReports moved={moved} />}
            </PageBody>
        </div>
    );
}

/** A flow open over the page: a header act, or a page's own door into one (a task to answer, a subject to warn about). */
type IntelDialog =
    | { kind: 'file'; task?: FileTaskContext; about?: FileAbout }
    | { kind: 'bulletin'; subject?: IntelSubjectRef; at?: RaisedAt }
    | { kind: 'advisory' }
    | { kind: 'task'; eyes?: EyesContext }
    | { kind: 'sighting' };

export default IntelView;
