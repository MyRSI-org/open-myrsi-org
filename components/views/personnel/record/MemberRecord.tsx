import React, { ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActionButton, LEASE_TICK_MS, PageBar, TabStrip, type TabItem } from '../../../shared/ui';
import { useFormatDate } from '../../../../contexts/AuthContext';
import { useModalActions } from '../../../../contexts/useModalActions';
import { useNow } from '../../../../hooks/useNow';
import { usePersonnelRecord, type PersonnelRecordState } from '../../../../hooks/usePersonnelRecord';
import { withViewTransition } from '../../../../lib/motion';
import CertificationsSection from './CertificationsSection';
import CommendationsSection from './CommendationsSection';
import type { ConductEntry } from './ConductSection';
import HistoryStream, { HISTORY_HEADING_ID, type HistoryFilter, type HistoryOpeners } from './HistoryStream';
import OverviewPanel from './OverviewPanel';
import PositionsSection from './PositionsSection';
import RecordHeader from './RecordHeader';
import ServiceLine from './ServiceLine';
import RecordSection, { SkeletonLine, TRY_AGAIN } from './RecordSection';
import { Skeleton } from '../../../shared/ui/surface/Skeleton';
import { RecordContext, type RecordContextValue } from './recordContext';
import { ENTER_CLASS, MANAGE_TAB, MANAGE_TAB_LABEL, RECORD_OWN_TABS, RECORD_TAB_LABEL, buildHistory, historyChips, serviceTabCount, type RecordOwnTab, type SectionOwner } from './recordFormat';

export type { RecordOwnTab };
import { useHistoryPages } from './useHistoryPages';

/**
 * The one member file.
 *
 * The same component for the member, a lead and HR; each section renders only what the server sent
 * (`personnel_record`): a section the viewer may not read is absent, one that could not be read
 * says so. `manage` is the staff tools (ManagePanel), drawn as the LAST tab, Manage, only when the panel says it has
 * something for this viewer on this record; `extraSections` is where later modules mount their own sections without
 * re-opening this file.
 *
 * The header, then ONE tab bar (the kit's page tabs at the hero's foot; Overview, Service, Awards, then the mount's
 * own `tabs`, such as Profile, Learning and Settings), then ONE tab panel, and one page scroll; nothing inside the
 * record scrolls on its own. Overview is the band and two independent stacks (OverviewPanel); Service is the postings
 * and the whole history (filter bar, pager); Awards is every commendation and certification. The header rises once,
 * on mount; each panel's cards rise in turn from 0 when its tab opens, folding under the device's and the member's
 * reduce. A mount addresses the tab (`tab` / `onTab`, `record` is Overview); without one the record keeps its own. A
 * tab the record does not draw opens Overview, and a mount that addresses it is told to correct its address
 * (`onTab(…, { replace: true })`).
 *
 * The staff tools are the Manage tab, never a column beside the record, so nothing sits beside a short tab and nothing
 * scrolls on its own. The panel stays mounted once opened (a draft survives a look at Service), hidden while another
 * tab is on screen. The embedded record (the HR case file's Background, itself a tab) draws Overview alone and no tab
 * bar; its links to Service and Awards go through the mount's `onTab`. Without one (a viewer the full record does not
 * open for) it keeps the record's own three tabs in place, so nothing the case file showed is lost.
 *
 * Layout follows the RECORD's own width, never the viewport: the file mounts under the app's
 * sidebar and, in HR and Admin, under their own nav too, so a wide screen can leave it narrow. The
 * band, the stacks and the header switch on container queries (`@container/record` on the panel,
 * `@container/file` on the whole record).
 */
export type MemberRecordVariant = 'page' | 'embedded';


/** A tab the mount adds after the record's own (Profile, Learning, Settings). */
export interface RecordExtraTab {
    key: string;
    label: string;
    content: ReactNode;
    /** A hairline before it (your own Learning and Settings, set apart from the record). */
    divider?: boolean;
    /** It needs nothing from the record (Learning, Settings): it opens even while the record cannot be read. */
    standalone?: boolean;
}

/** A section another module mounts on the record. */
export interface RecordSectionSpec {
    /** Stable key (React key and the section's anchor). */
    id: string;
    title: string;
    /** The owner microlabel. */
    owner: SectionOwner;
    content: ReactNode;
    /** The header's mark, a Font Awesome class (each record card carries its own). */
    icon?: string;
    /** A short line at the header's end (who reads it), as the record's own sections carry. */
    aside?: ReactNode;
    /** The tab it sits on (default Overview, at the foot of its main stack). */
    tab?: RecordOwnTab;
}

export interface MoveHow {
    /** A correction (the address named a tab this record does not draw): replace the entry, never push one. */
    replace?: boolean;
}

export interface MemberRecordProps {
    userId: number;
    variant?: MemberRecordVariant;
    /** The staff tools (ManagePanel): the Manage tab, last, drawn only when the panel has something for this viewer. */
    manage?: ReactNode;
    /** The Manage tab's intent, where its tools' code loads on its own (MemberRecordView's ManageMount): only code moves. */
    manageIntent?: TabItem['intent'];
    extraSections?: RecordSectionSpec[];
    /**
     * The way back, drawn as the kit PageBar's first crumb over the record (`backLabel` › the member's name). The bar
     * names no heading: the page that mounts the record (People Ops) owns the one h1.
     */
    onBack?: () => void;
    backLabel?: string;
    /**
     * The record already read by the mount (the me surface reads it once for its tabs).
     * Absent: this component reads it.
     */
    source?: PersonnelRecordState;
    /** Opens a history row's operation or request, through the mount's gated openers. Absent: rows are plain. */
    historyOpeners?: HistoryOpeners;
    /** A quiet line about the page, inside the hero (RecordHeader `note`). */
    headerNote?: ReactNode;
    /** The tab on screen, when the mount addresses it (`record` is Overview). Absent: the record keeps its own. */
    tab?: string;
    /** A tab chosen (a navigation), or a correction (`replace`). */
    onTab?: (tab: string, how?: MoveHow) => void;
    /** The mount's own tabs after Overview, Service and Awards. */
    tabs?: RecordExtraTab[];
    /** The tab bar's accessible name. */
    tabsLabel?: string;
    /** What the reader can do here, in the header beside who they are (your own record's SelfActions), on the record's own tabs. */
    actions?: ReactNode;
    /** The slot under each conduct entry for what a later module offers on it. */
    conductActions?: (entry: ConductEntry) => ReactNode;
    /** Under the Awards tab's certifications, what the Academy adds there (the training record's link). */
    awardsExtra?: ReactNode;
}

export const NOT_ON_ROSTER = "This member isn't on the roster.";
export const RECORD_FAILED = "Couldn't read this record.";
/** Said (to assistive tech) by the Manage tab's dot. */
export const MANAGE_UNSAVED = 'unsaved changes';

/**
 * "Full history" from the embedded record (the case file) opens the member's full record, a new instance: the intent
 * to land on the history's heading travels here, for that member, and lapses if no record takes it soon.
 */
let historyFocusHandoff: { userId: number; at: number } | null = null;
const HANDOFF_MS = 10_000;
function handOffHistoryFocus(userId: number): void {
    historyFocusHandoff = { userId, at: Date.now() };
}
function historyFocusHandedTo(userId: number): boolean {
    return historyFocusHandoff !== null && historyFocusHandoff.userId === userId && Date.now() - historyFocusHandoff.at < HANDOFF_MS;
}
function clearHistoryFocusHandoff(): void {
    historyFocusHandoff = null;
}

/** A record tab's cards while the record loads. */
function PanelSkeleton({ tab }: { tab: string }) {
    return <div aria-busy="true" aria-label="Loading the record" className="flex flex-col gap-[14px]"><PanelSkeletonCards tab={tab} /></div>;
}

function PanelSkeletonCards({ tab }: { tab: string }) {
    if (tab === 'service') {
        return (
            <>
                <RecordSection id="record-postings" title="Postings" owner="people" state="loading" />
                <RecordSection id="record-history" title="Service history" owner="personnel" state="loading" />
            </>
        );
    }
    if (tab === 'awards') {
        return (
            <>
                <RecordSection id="record-commendations" title="Commendations" owner="personnel" state="loading" />
                <RecordSection id="record-certifications" title="Certifications" owner="academy" state="loading" />
            </>
        );
    }
    return (
        <>
            <div className="grid grid-cols-1 @xl/record:grid-cols-3 border-y border-line" aria-hidden="true">
                {['a', 'b', 'c'].map((k) => (
                    <div key={k} className="py-3.5 flex flex-col gap-2 @xl/record:px-5 @xl/record:first:pl-0"><SkeletonLine className="w-1/2" /><SkeletonLine className="w-2/3 h-6" /></div>
                ))}
            </div>
            <div className="grid grid-cols-1 @3xl/record:grid-cols-[minmax(0,1fr)_300px] gap-[14px] items-start">
                <RecordSection id="record-awards-glance" title="Awards" owner="personnel" state="loading" />
                <RecordSection id="record-posts" title="Posts held" owner="people" state="loading" />
            </div>
        </>
    );
}

function HeaderSkeleton({ page, tabs }: { page: boolean; tabs: ReactNode }) {
    return (
        <div className={page ? 'border-b border-line bg-chrome px-4 md:px-6 pt-5 pb-6' : 'pb-5'}>
            <div className="flex items-center gap-5" aria-hidden="true">
                <Skeleton className={`${page ? 'size-[92px]' : 'size-[68px]'} rounded-[22%] shrink-0`} />
                <div className="flex flex-col gap-2 flex-1 max-w-sm"><SkeletonLine className="h-5 w-2/3" /><SkeletonLine className="w-1/3" /><SkeletonLine className="w-1/2" /></div>
            </div>
            {tabs != null && <div className={page ? 'mt-5 -mb-6' : 'mt-4'} data-record-tabs="">{tabs}</div>}
        </div>
    );
}

export default function MemberRecord({
    userId, variant = 'page', manage, extraSections, onBack, backLabel, source, historyOpeners, headerNote, tab, onTab, tabs: extraTabs, tabsLabel = 'Record', actions,
    conductActions, awardsExtra, manageIntent,
}: MemberRecordProps) {
    const own = usePersonnelRecord(userId, source === undefined);
    const { status, record, retry } = source ?? own;
    // The history's older pages. Called on every render, loading included, so the hook order
    // never changes; only the history reads the paged record.
    const paging = useHistoryPages(userId, record);
    const fmt = useFormatDate();
    const prefs = fmt.prefs;
    const now = useNow(LEASE_TICK_MS).getTime();
    const { setIsManageSpecializationsModalOpen } = useModalActions();
    const page = variant === 'page';

    const [filter, setFilter] = useState<HistoryFilter>('all');
    // Whether the Manage panel has anything for this viewer here: null until it has read the record and said.
    const [manageEmpty, setManageEmpty] = useState<boolean | null>(null);
    const [ownTab, setOwnTab] = useState<string>('record');
    const reportManageEmpty = useCallback((empty: boolean | null) => setManageEmpty(empty), []);
    // A block in Manage holds an unsaved edit: the Manage tab carries a mark while another tab is on screen.
    const [manageDirty, setManageDirty] = useState(false);
    const reportManageDirty = useCallback((dirty: boolean) => setManageDirty(dirty), []);

    // The tabs: the record's own, then the mount's, then Manage. A tab the record does not draw opens Overview. The
    // embedded record (inside a case file's own tab) draws Overview alone, with no bar, and its links go through the
    // mount (`onTab`); with no mount to follow them it keeps the record's own tabs in place (`inPlace`), so a viewer
    // the full record does not open for still reads the service and awards there.
    const extras = useMemo(() => (page ? extraTabs ?? [] : []), [page, extraTabs]);
    const inPlace = !page && onTab === undefined;
    const ownsTab = page ? tab === undefined : inPlace;
    const hasManage = manage != null && page;
    const manageDrawn = hasManage && manageEmpty === false;
    // Before the panel has said, an address naming Manage waits on it rather than being corrected away.
    const managePending = hasManage && manageEmpty === null;
    const requested = page ? tab ?? ownTab : inPlace ? ownTab : 'record';
    const drawn = [...RECORD_OWN_TABS, ...extras.map((t) => t.key), ...(manageDrawn ? [MANAGE_TAB] : [])] as string[];
    const shown = drawn.includes(requested) || (requested === MANAGE_TAB && managePending) ? requested : 'record';
    const manageShown = shown === MANAGE_TAB;
    const extraShown = extras.find((t) => t.key === shown) ?? null;
    const failed = status === 'notFound' || status === 'error';
    const ready = status === 'ready' && record !== null;
    const ctx = useMemo<RecordContextValue>(
        () => ({ status, record, retry, manageOpen: manageShown, reportManageEmpty, reportManageDirty }),
        [status, record, retry, manageShown, reportManageEmpty, reportManageDirty],
    );

    // A mount that addresses the tab hears of a correction once the record knows which tabs it draws.
    const onTabRef = useRef(onTab);
    useEffect(() => { onTabRef.current = onTab; });
    useEffect(() => {
        if (page && tab !== undefined && ready && tab !== shown) onTabRef.current?.(shown, { replace: true });
    }, [page, tab, shown, ready]);
    // A record that keeps its own tab forgets one it no longer draws (Manage gone when the only staff block, a live
    // shift, ended), so the tab never comes back on its own later.
    if (ownsTab && ready && ownTab !== shown) setOwnTab(shown);

    // A mount that addresses the tab follows the choice (`onTab`); otherwise the record keeps it.
    const select = useCallback((key: string) => {
        if (onTab) withViewTransition(() => onTab(key));
        else withViewTransition(() => setOwnTab(key));
    }, [onTab]);

    // Overview's "Full history": the Service tab on every kind, and keyboard focus on the history's heading once it is
    // drawn, so the next Tab moves through the history the reader asked for.
    // From the embedded record (the case file) the link leaves this instance behind, so the intent is handed to the
    // record that opens next for the same member (`handOffHistoryFocus`).
    const focusHistoryRef = useRef(false);
    const openHistory = useCallback(() => {
        focusHistoryRef.current = true;
        if (!page && onTab) handOffHistoryFocus(userId);
        setFilter('all');
        select('service');
    }, [select, page, onTab, userId]);
    useEffect(() => {
        if (shown !== 'service' || typeof document === 'undefined') return;
        const handed = page && historyFocusHandedTo(userId);
        if (!focusHistoryRef.current && !handed) return;
        const heading = document.getElementById(HISTORY_HEADING_ID);
        if (!heading) return;
        focusHistoryRef.current = false;
        if (handed) clearHistoryFocusHandoff();
        const section = document.getElementById('record-history');
        if (section && typeof section.scrollIntoView === 'function') section.scrollIntoView({ behavior: 'smooth', block: 'start' });
        heading.focus({ preventScroll: true });
    });

    const history = paging.record ?? record;
    const chips = useMemo(() => (history ? historyChips(history, buildHistory(history)) : null), [history]);
    const serviceCount = chips ? serviceTabCount(chips) : null;
    const awardsCount = record ? record.commendations.length + record.certifications.length : 0;
    const items: TabItem[] = [
        { key: 'record', label: RECORD_TAB_LABEL.record },
        { key: 'service', label: RECORD_TAB_LABEL.service, badge: serviceCount ?? undefined },
        { key: 'awards', label: RECORD_TAB_LABEL.awards, badge: awardsCount > 0 ? awardsCount : undefined },
        ...extras.map((t) => ({ key: t.key, label: t.label, divider: t.divider })),
        // The staff's tools, set apart from the record's own tabs by a hairline and marked with the tools' sliders; a dot
        // while a block there holds an unsaved edit.
        ...(manageDrawn ? [{
            key: MANAGE_TAB,
            label: <span className="inline-flex items-center gap-[7px]"><i className="fa-solid fa-sliders text-[11px]" aria-hidden="true" />{MANAGE_TAB_LABEL}</span>,
            divider: true,
            intent: manageIntent,
            badge: manageDirty ? (
                <span data-manage-dirty="" className={`${ENTER_CLASS} block size-1.5 rounded-full bg-accent`}><span className="sr-only">{MANAGE_UNSAVED}</span></span>
            ) : undefined,
        }] : []),
    ];
    const strip = page || inPlace ? <TabStrip items={items} value={shown} onChange={select} aria-label={tabsLabel} ruled={false} phoneGrid /> : null;

    // The mount's own acts sit in the header on the record's tabs (never on your Profile, Learning or Settings).
    const headerActions = !extraShown && actions != null ? actions : undefined;
    const panelPad = page ? 'px-4 md:px-6 py-5' : 'pt-4';
    const panelLabel = extraShown?.label ?? (manageShown ? MANAGE_TAB_LABEL : RECORD_TAB_LABEL[shown as RecordOwnTab]);

    const extraSection = (s: RecordSectionSpec, enterIndex?: number) => (
        <RecordSection key={s.id} id={`record-${s.id}`} title={s.title} owner={s.owner} icon={s.icon} actions={s.aside} enterIndex={enterIndex}>{s.content}</RecordSection>
    );
    const sectionsOn = (t: RecordOwnTab) => (extraSections ?? []).filter((s) => (s.tab ?? 'record') === t);

    let header: ReactNode;
    let panel: ReactNode;
    if (failed) {
        const standalone = extras.some((t) => t.standalone);
        header = (
            <div className={page ? 'px-4 md:px-6 py-10' : 'py-6'}>
                <div role="status" className="flex flex-wrap items-center gap-x-3 gap-y-2">
                    <p className="text-[14px] text-ink-2">{status === 'notFound' ? NOT_ON_ROSTER : RECORD_FAILED}</p>
                    {status === 'error' && <ActionButton variant="ghost" size="sm" onClick={retry}>{TRY_AGAIN}</ActionButton>}
                </div>
                {/* What needs nothing from the record (your Learning, your Settings) still opens. */}
                {standalone && <div className={page ? 'mt-6 -mb-10' : 'mt-4'} data-record-tabs="">{strip}</div>}
            </div>
        );
        panel = standalone && extraShown?.standalone ? extraShown.content : null;
        if (standalone) header = <div className={page ? 'border-b border-line' : ''}>{header}</div>;
    } else {
        header = ready && record
            ? <RecordHeader subject={record.subject} now={now} variant={variant} actions={headerActions} intro={record.profile?.intro} note={extraShown?.standalone ? undefined : headerNote} tabs={strip} clearance={record.clearance} serviceLine={<ServiceLine record={record} now={now} timeZone={prefs.timezone} onOpen={openHistory} />} openUnit={historyOpeners?.unit} />
            : <HeaderSkeleton page={page} tabs={strip} />;
        if (manageShown) panel = null;
        else if (extraShown) panel = extraShown.content;
        else if (!ready || !record || !history) panel = <PanelSkeleton tab={shown} />;
        else if (shown === 'service') {
            panel = (
                <>
                    <PositionsSection read={record.positions} prefs={prefs} loading={false} onRetry={retry} enterIndex={0} />
                    <HistoryStream
                        record={history}
                        more={paging.more}
                        onMore={paging.loadMore}
                        filter={filter}
                        onFilter={setFilter}
                        prefs={prefs}
                        onRetry={retry}
                        openers={historyOpeners}
                        enterIndex={1}
                        resetKey={record}
                    />
                    {sectionsOn('service').map((s) => extraSection(s, 2))}
                </>
            );
        } else if (shown === 'awards') {
            panel = (
                <>
                    <CommendationsSection rows={record.commendations} prefs={prefs} loading={false} enterIndex={0} />
                    <CertificationsSection rows={record.certifications} prefs={prefs} loading={false} enterIndex={1} />
                    {awardsExtra}
                    {sectionsOn('awards').map((s) => extraSection(s, 2))}
                </>
            );
        } else {
            panel = (
                <OverviewPanel
                    record={record}
                    history={history}
                    more={paging.more}
                    now={now}
                    prefs={prefs}
                    onRetry={retry}
                    openers={historyOpeners}
                    staff={manage != null}
                    serviceCount={serviceCount}
                    onOpenAwards={() => select('awards')}
                    onOpenHistory={openHistory}
                    onEditSpecialisations={record.subject.isSelf ? () => setIsManageSpecializationsModalOpen(true) : undefined}
                    extras={sectionsOn('record').map((s) => extraSection(s, 2))}
                    conductActions={conductActions}
                />
            );
        }
    }

    // The Manage panel is mounted wherever the record's tabs are (it says whether it has anything, which decides the
    // tab), and once opened it stays, hidden while another tab is on screen, so a half-typed note survives a look at
    // Service. It never sits beside a tab: one panel on screen, one page scroll.
    const manageHere = hasManage && !failed;
    return (
        <RecordContext value={ctx}>
            <div data-member-record={userId} data-variant={variant} className="@container/file min-w-0">
                {page && onBack && <PageBar crumbs={[{ label: backLabel ?? 'Back', onClick: onBack }, { label: record?.subject.name ?? 'Member record' }]} heading={false} />}
                {header}
                {(panel !== null || manageHere) && (
                    <div className={panelPad}>
                        {/* Keyed on the tab: each tab mounts fresh, so its cards rise in turn when it opens. */}
                        {panel !== null && (
                            <div
                                key={shown}
                                role="tabpanel"
                                aria-label={panelLabel}
                                className="@container/record min-w-0 flex flex-col gap-[14px]"
                                data-record-file=""
                                data-record-panel={shown}
                            >
                                {panel}
                            </div>
                        )}
                        {manageHere && (
                            <div
                                role="tabpanel"
                                aria-label={MANAGE_TAB_LABEL}
                                hidden={!manageShown}
                                className="@container/record min-w-0"
                                data-record-file={manageShown ? '' : undefined}
                                data-record-panel={MANAGE_TAB}
                            >
                                {manage}
                            </div>
                        )}
                    </div>
                )}
            </div>
        </RecordContext>
    );
}
