import React, { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { HydratedOperation, OperationOrderSection } from '../../../types';
import { OperationStatus } from '../../../types';
import { holdDrawnRelation, liveTargetsOf, operationTieOf } from '../../../lib/support/drawnRelation';
import { ActionButton, PageBar, Panel, SkeletonRows } from '../../shared/ui';
import { SKELETON_DELAY_MS } from '../../shared/ui/surface/useShownAfter';
import { useAuth, useFormatDate } from '../../../contexts/AuthContext';
import { useData } from '../../../contexts/DataContext';
import { useNavigation } from '../../../contexts/NavigationContext';
import { useOperations } from '../../../contexts/OperationsContext';
import { useNow } from '../../../hooks/useNow';
import { zoneLabel } from '../../../lib/operations/lanes';
import { isOperationGone } from '../../../lib/operations/refusal';
import type { OpTab } from '../../../lib/addressable';
import { mergeOperationDetail } from './mergeOperationDetail';
import { OPERATION_DETAIL_REFRESH_EVENT, announceDetailChanged, heardByOperation } from './debrief/debriefClient';
import { peekHandedRead, takeHandedRead } from './addressRead';
import { withViewTransition } from '../../../lib/motion';
import OpHeader from './shell/OpHeader';
import { isClassifiedOperation } from './centre/centreModel';
import OpTabs from './shell/OpTabs';
import CommandControl from './shell/CommandControl';
import AdministerDialog from './shell/AdministerDialog';
import OpMoreMenu from './shell/OpMoreMenu';
import SeriesScopeBar from './shell/SeriesScopeBar';
import { mayAddToCalendar } from './shell/addToCalendar';
import {
    OP_TABPANEL_ID, SERIES_SCOPE_WORDS, TAB_WORDS, abilitiesOf, commandMovesOf, defaultTab, headerFactsOf, intentBarShows, mayMakeRepeat, mayStopSeries, opTabId, opTabsOf, planChecklistOf,
    seriesSaveLine, seriesScopeShows, shownTab, splitBriefUpdates, statusLineOf, type OpAbilities, type SeriesSaveLine,
} from './shell/shellModel';
import { OrderWriteProvider, clearSeriesEdit, peekSeriesEdit, type OrderScope, type OrderWrite } from './plan/orderWrite';
import IntentBar from './roster/IntentBar';
import { MissionSection, OrderFrozenBar, SituationSection } from './plan/MissionSituation';
import { ExecutionSection } from './plan/ExecutionSection';
import { AdminSection } from './plan/AdminSection';
import { CommandSection } from './plan/CommandSection';
import { ordersBySection } from './plan/planModel';
import RunPhase from './run/RunPhase';
import DebriefPhase from './debrief/DebriefPhase';
import { OrderDetailsInPlace } from './plan/OrderDetails';
import JoinCodeDialog from './centre/JoinCodeDialog';
import { useOpNetDrop } from './useOpNetDrop';
import { holdOperationPage } from '../../../lib/operations/openPage';
import { opGuestsOf } from './opGuests';
import { MemberChipGuestsContext } from '../../shared/ui/surface/memberChipGuests';
import { WikiReaderEnvContext } from '../wiki/reader/wikiReaderEnv';
import { useWikiTextEnv } from '../wiki/reader/wikiTextEnv';

interface OperationDetailViewProps {
    operation: HydratedOperation;
    onBack: () => void;
}

/** The detail read's state: what the shell can draw from it. */
type DetailState = 'loading' | 'ready' | 'gone' | 'withheld' | 'failed';


/**
 * The operation: one record in tabs, S Situation · M Mission · E Execution · A Admin & Logistics · C Command & Signal,
 * then Live (from go-live) and Debrief (at close). The status decides which tabs exist and which one opens (Situation
 * before go-live, Live while it runs, Debrief once closed); an address that names a tab is honoured while the tab exists
 * (`?view=operation-detail&operation=<id>&tab=…`), and picking the status's own tab again goes back to following the
 * status. A tab that does not apply is absent.
 *
 * The header carries the ONE command control (Publish / Go live / Close / Reopen, with the checklist), and the intent bar
 * (I'm in / Maybe / Can't) for anyone who may join; on a phone the intent bar is the bottom bar. On Live while it runs,
 * Close is the Command bar's and a roster member's seat and Stand down are the You bar's.
 *
 * Reads the DETAIL (`operation:get_details`) over the list row (mergeOperationDetail), unless the address that opened it has read
 * it already (addressRead.ts: a push tap, a reload, Back), and reads it again on
 * `app:realtime:operation-detail-refresh` (its own id, or none), the realtime relay's own event and the one every write in
 * the tabs raises when it lands. The server decides everything the viewer may see and do (`viewer`): a control the
 * viewer may not use is not drawn.
 */
const OperationDetailView: React.FC<OperationDetailViewProps> = ({ operation: initialOperation, onBack }) => {
    const { rpcAction } = useData();
    const { operations, updateOperationDetails, updateSeries } = useOperations();
    const { currentUser, hasPermission } = useAuth();
    const fmt = useFormatDate();
    const { operationTab, setOperationTab, replaceOperationTab } = useNavigation();
    const nowMs = useNow(30_000).getTime();
    const opId = initialOperation.id;

    const [handed] = useState(() => peekHandedRead(opId));
    const [detail, setDetail] = useState<HydratedOperation | null>(handed?.detail ?? null);
    const [state, setState] = useState<DetailState>(handed === null ? 'loading' : handed.refused ?? 'ready');
    const [refreshFailed, setRefreshFailed] = useState(handed?.refused === 'failed');
    const [dialog, setDialog] = useState<'administer' | 'code' | null>(null);
    // The order's details and Administer are two sections of the page: opening one never takes the other (and what it holds) away.
    const [detailsOpen, setDetailsOpen] = useState(false);
    const seqRef = useRef(0);

    const fetchDetail = useCallback(async () => {
        const mine = ++seqRef.current;
        try {
            const result = await rpcAction('operation:get_details', { operationId: opId }) as HydratedOperation | null;
            if (mine !== seqRef.current) return;
            if (!result) { setState('gone'); return; }
            if ((result as { withheld?: unknown }).withheld === 'code') { setState('withheld'); return; }
            setDetail(result);
            setState('ready');
            setRefreshFailed(false);
        } catch (e) {
            if (mine !== seqRef.current) return;
            if (isOperationGone(e)) { setState('gone'); return; }
            // A read that failed after one landed keeps the last one on screen, and says so.
            setState((s) => (s === 'ready' ? s : 'failed'));
            setRefreshFailed(true);
        }
    }, [rpcAction, opId]);

    useEffect(() => {
        // What the address read is this record's first answer (a refusal too); one that changed on the way over is drawn, and read again.
        const taken = takeHandedRead(opId);
        if (handed !== null && taken?.read === handed && !taken.changed) return;
        void (async () => { await fetchDetail(); })();
    }, [fetchDetail, opId, handed]);

    // The relay of `operation_update` (DataCoreContext) and every write in the tabs: read it again. One that names no operation is
    // heard too (heardByOperation): a series' signal, and the relay's trailing call, which stands for this one's perhaps. A page
    // that has said the operation is no longer available hears only a signal that names it: each id-less one would be refused
    // again (an audited denial) with nothing to show. The address and Back read it again.
    const gone = state === 'gone';
    useEffect(() => {
        const handler = (e: Event) => {
            const detail = (e as CustomEvent).detail as { operationId?: unknown } | null | undefined;
            if (gone && detail?.operationId !== opId) return;
            if (heardByOperation(detail, opId)) void fetchDetail();
        };
        window.addEventListener(OPERATION_DETAIL_REFRESH_EVENT, handler);
        return () => window.removeEventListener(OPERATION_DETAIL_REFRESH_EVENT, handler);
    }, [opId, fetchDetail, gone]);

    // Acts made here settle the list on this one row: the page reads its own detail again after each (lib/operations/openPage).
    useEffect(() => holdOperationPage(opId), [opId]);

    const listOp = useMemo(() => operations.find((op) => op.id === opId) ?? initialOperation, [operations, opId, initialOperation]);
    const operation = useMemo(() => mergeOperationDetail(listOp, detail), [listOp, detail]);
    // The relation this page is drawn with, held while it is on screen for a picture's filing (only ever narrowing): the
    // server's viewer flags, and the debrief's Awards panel (DebriefPhase mayAward) when it may be drawn.
    const drawnTie = operationTieOf(operation.viewer);
    const drawnAwards = operation.status === OperationStatus.Concluded && hasPermission('admin:award:commendation');
    // A link chip in the order or the debrief as drawn, and the targets it drew live: the filing asks a triager for each of
    // them though they are edited out by Send.
    const drawnLinks = [operation.description, operation.situation, operation.roe, operation.aarSummary].some((t) => typeof t === 'string' && t.includes('[['));
    const drawnReads = useMemo(() => liveTargetsOf(operation.textLinks).join(' '), [operation.textLinks]);
    useEffect(() => (drawnTie ? holdDrawnRelation('operation', opId, {
        tie: drawnTie, awards: drawnAwards, links: drawnLinks, ...(drawnLinks ? { reads: drawnReads === '' ? [] : drawnReads.split(' ') } : {}),
    }) : undefined), [opId, drawnTie, drawnAwards, drawnLinks, drawnReads]);
    // The op net leaves the dock's room set when the operation leaves Active. Here, not in the panel: the
    // move itself unmounts the panel (Live changes body, the shell changes tab) before it could see it.
    useOpNetDrop(operation);
    // What a link chip in the order or the debrief may open.
    const textEnv = useWikiTextEnv();
    // The operation's guests, handed to every member chip under the shell (the label, marked Guest, no link).
    const guests = useMemo(() => opGuestsOf(operation), [operation]);

    const timeZone = fmt.prefs.timezone;
    const zone = zoneLabel(timeZone, nowMs);
    const abilities = abilitiesOf(operation, currentUser);
    const own = defaultTab(operation.status);
    const tab = shownTab(operationTab, operation.status);
    // The command control's first move decides the checklist its gaps are counted against; those gaps mark their tabs.
    const moves = detail ? commandMovesOf(operation, abilities, nowMs) : [];
    const purpose = moves[0]?.purpose ?? null;
    const gaps = detail && purpose ? planChecklistOf(operation, purpose).gaps : [];
    const tabs = opTabsOf(operation.status, gaps);
    const status = statusLineOf(operation, nowMs, timeZone, (iso) => fmt.date(iso));
    const facts = headerFactsOf(operation, timeZone, zone);
    const orders = useMemo(() => ordersBySection(operation.log), [operation.log]);
    // Live while it runs: Close moves into the Command bar, and a roster member's answer, seat and Stand down into the You bar.
    const liveFrame = tab === 'live' && abilities.live;
    const showIntent = !!detail && intentBarShows(operation, hasPermission('operations:view')) && !(liveFrame && abilities.onRoster);
    // An address naming a tab this status does not have (tab=live on a scheduled operation) draws the status's own tab;
    // once the detail read says the status, the address says so too, in place (a correction, never a new entry).
    const strayTab = !!detail && operationTab !== null && shownTab(operationTab, operation.status) !== operationTab;
    useEffect(() => {
        if (strayTab) replaceOperationTab(null);
    }, [strayTab, replaceOperationTab]);

    // Picking the status's own tab again follows the status from here on (no tab in the address).
    const pickTab = useCallback((next: OpTab) => {
        if (next === tab) return;
        withViewTransition(() => setOperationTab(next === own ? null : next));
    }, [tab, own, setOperationTab]);
    // A status move made here (publish, go live, close, reopen): follow the operation to its own tab.
    const followStatus = useCallback(() => setOperationTab(null), [setOperationTab]);
    const fix = (where: OpTab | 'details') => {
        if (where === 'details') setDetailsOpen(true);
        else pickTab(where);
    };
    // "This one | The series". Shown only on an instance a series edit reaches, for whoever may make one; while it is not shown a save is
    // this operation's, whatever was last picked. EDIT on the rail lands here with The series picked.
    const holdsManage = hasPermission('operations:manage');
    const scopeShows = !!detail && seriesScopeShows(operation, abilities, holdsManage, nowMs);
    const [scopeFor, setScopeFor] = useState<{ opId: string; scope: OrderScope }>(() => ({ opId, scope: peekSeriesEdit(opId) ? 'series' : 'one' }));
    if (scopeFor.opId !== opId) setScopeFor({ opId, scope: peekSeriesEdit(opId) ? 'series' : 'one' });
    useEffect(() => { clearSeriesEdit(opId); }, [opId]);
    const scope: OrderScope = scopeShows ? scopeFor.scope : 'one';
    const [seriesSaved, setSeriesSaved] = useState<SeriesSaveLine | null>(null);
    const seriesRev = operation.series?.rev;
    const seriesRuns = operation.series?.occurrences ?? 0;
    // The order's fields save themselves, so series writes come a pause apart, often before the read after the last one lands: they go
    // one at a time, each compared on the newest rev this screen knows (the read's, or the last save's answer).
    const savedRevRef = useRef<{ opId: string; rev: number } | null>(null);
    const seriesChainRef = useRef<Promise<unknown>>(Promise.resolve());
    const writeOrder = useCallback(async (updates: Record<string, unknown>) => {
        if (scope !== 'series' || typeof seriesRev !== 'number') return updateOperationDetails(opId, updates);
        const { brief, rest } = splitBriefUpdates(updates);
        let answer: unknown = null;
        if (Object.keys(brief).length > 0) {
            const turn = seriesChainRef.current.catch(() => undefined).then(async () => {
                const known = savedRevRef.current?.opId === opId ? savedRevRef.current.rev : null;
                const saved = await updateSeries(opId, known !== null && known > seriesRev ? known : seriesRev, brief);
                const rev = (saved as { rev?: unknown } | null)?.rev;
                if (typeof rev === 'number') savedRevRef.current = { opId, rev };
                return saved;
            });
            seriesChainRef.current = turn;
            try {
                const saved = await turn;
                setSeriesSaved(seriesSaveLine(saved, seriesRuns));
                answer = saved;
            } finally {
                // A series signal carries no id, so another editor's rev reaches here only by reading again: the next press then compares the new one.
                announceDetailChanged(opId);
            }
        }
        // What is this operation's own (a code, the start notice, the notes) was never the series'. The series' answer, when it took
        // part of the press, is what the editor reads (its failed list), whatever else this operation saved.
        const own = Object.keys(rest).length > 0 ? await updateOperationDetails(opId, rest) : null;
        return answer ?? own;
    }, [scope, seriesRev, seriesRuns, updateOperationDetails, updateSeries, opId]);
    const orderWrite: OrderWrite = { scope, write: writeOrder, note: scopeShows ? SERIES_SCOPE_WORDS[scope] : undefined };
    const pickScope = useCallback((next: OrderScope) => {
        setScopeFor({ opId, scope: next });
        setSeriesSaved(null);
    }, [opId]);
    const canRepeat = !!detail && mayMakeRepeat(operation, abilities, holdsManage, nowMs);
    const canStop = !!detail && mayStopSeries(operation, abilities, holdsManage);

    // The order's details (ORDER_FIELDS): saved, then the detail read again.
    const saveDetails = useCallback(async (updates: Record<string, unknown>) => {
        const answer = await writeOrder(updates);
        announceDetailChanged(opId);
        return answer;
    }, [writeOrder, opId]);
    const editDetails = abilities.editOrder && detail ? () => setDetailsOpen(true) : undefined;
    const control = moves.length > 0 ? <CommandControl operation={operation} abilities={abilities} nowMs={nowMs} onMoved={followStatus} onFix={fix} /> : undefined;
    const closeDetails = () => setDetailsOpen(false);

    if (state === 'gone' || state === 'withheld') {
        return (
            <div className="flex h-full flex-col bg-ground" data-testid="op-unavailable">
                {/* The record page keeps its bar with nothing read: the last crumb is the page's one h1, and it
                       names no operation, since the detail read gave none.  */}
                <PageBar icon="fa-sitemap" crumbs={[{ label: 'Operations', onClick: onBack }, { label: 'Operation' }]} />
                <div className="flex flex-1 flex-col items-center justify-center gap-4 p-6">
                    <Panel padding="lg" className="max-w-md text-center">
                        <p className="text-[14px] text-ink-2">
                            {state === 'withheld' ? 'This operation needs its code.' : 'This operation is no longer available.'}
                        </p>
                        <div className="mt-4 flex justify-center gap-2">
                            {state === 'withheld' && <ActionButton size="sm" onClick={() => setDialog('code')}>Enter the code</ActionButton>}
                            <ActionButton variant="ghost" size="sm" onClick={onBack}>Back to operations</ActionButton>
                        </div>
                    </Panel>
                </div>
                {/* The code puts the viewer back on the roster: read the operation again rather than wait on the
                    socket (the dialog's own re-open lands on this same screen, which keeps its state). */}
                {dialog === 'code' && <JoinCodeDialog operation={operation} open onClose={() => { setDialog(null); void fetchDetail(); }} />}
            </div>
        );
    }

    return (
        <WikiReaderEnvContext value={textEnv}>
          <MemberChipGuestsContext value={guests}>
           <OrderWriteProvider value={orderWrite}>
            {/* An operation with a clearance or a caveat is a classified record: the report's picture draws the page as shapes. */}
            <div className="flex h-full flex-col bg-ground @container" data-testid="operation-detail" data-tab={tab} data-mirror={operation.mirror ? '' : undefined} data-capture-view={isClassifiedOperation(operation) ? 'classified' : undefined}>
                <OpHeader
                    operation={operation}
                    status={status}
                    facts={facts}
                    control={liveFrame ? undefined : control}
                    more={canRepeat || canStop || mayAddToCalendar(operation) ? <OpMoreMenu operation={operation} canRepeat={canRepeat} canStop={canStop} timeZone={timeZone} onGone={onBack} /> : undefined}
                    onBack={onBack}
                    onEditDetails={editDetails}
                    onAdminister={abilities.staff && detail ? () => setDialog('administer') : undefined}
                />
                {/* The intent bar: a row of the header from 40rem, the bottom bar on a phone (one element, moved by order). */}
                {showIntent && (
                    <div
                        className="shrink-0 bg-chrome px-4 pt-3 @min-[40rem]:px-6 @max-[40rem]:order-last @max-[40rem]:border-t @max-[40rem]:border-line @max-[40rem]:pb-[max(0.75rem,env(safe-area-inset-bottom))] @max-[40rem]:shadow-[0_-8px_24px_-12px_rgb(0_0_0/calc(0.5*var(--sf-drop-scale)))]"
                        data-testid="op-intent-row"
                    >
                        <IntentBar operation={operation} abilities={abilities} onGoTo={pickTab} />
                    </div>
                )}
                {/* The kit's page tabs, wrapping on a phone (never a sideways scroll). */}
                <div className="shrink-0 border-b border-line bg-chrome px-4 pt-1 @min-[40rem]:px-6">
                    <OpTabs items={tabs} value={tab} onChange={pickTab} />
                </div>
                <div
                    id={OP_TABPANEL_ID}
                    role="tabpanel"
                    aria-labelledby={opTabId(tab)}
                    tabIndex={-1}
                    className={`min-h-0 flex-1 overflow-y-auto outline-hidden [view-transition-name:op-tab]${tab === 'live' ? ' flex flex-col' : ''}`}
                >
                    {refreshFailed && (
                        <p role="status" className="flex items-center gap-2 border-b border-warn/30 bg-warn/6 px-4 py-2 text-[12px] text-ink-2 @min-[40rem]:px-6">
                            <i className="fa-solid fa-triangle-exclamation text-warn" aria-hidden="true" />
                            <span className="flex-1">{state === 'failed' ? "Couldn't read the operation." : "Couldn't refresh: this may be out of date."}</span>
                            <ActionButton variant="link" size="sm" onClick={() => { void fetchDetail(); }}>Try again</ActionButton>
                        </p>
                    )}
                    {/* The order's details open in place at the top of the page, above whichever tab is showing. */}
                    {detailsOpen && detail && abilities.editOrder && (
                        <div className="px-4 pt-4 @min-[40rem]:px-6">
                            <OrderDetailsInPlace operation={operation} timeZone={timeZone} zone={zone} onSave={saveDetails} onDone={closeDetails} />
                        </div>
                    )}
                    {/* Administer is a section of the page too, at its top, never a dialog over it. */}
                    {dialog === 'administer' && detail && abilities.staff && (
                        <div className="px-4 pt-4 @min-[40rem]:px-6">
                            <AdministerDialog operation={operation} abilities={abilities} onClose={() => setDialog(null)} onDeleted={() => { setDialog(null); onBack(); }} />
                        </div>
                    )}
                    {!detail ? (
                        <div className="px-4 py-6 @min-[40rem]:px-6" data-testid="op-loading">
                            {state === 'loading' && <SkeletonRows rows={4} bar="h-16 rounded-xl" label="Reading the operation" delay={SKELETON_DELAY_MS} />}
                        </div>
                    ) : tab === 'live' ? (
                        <RunPhase operation={operation} abilities={abilities} timeZone={timeZone} onGoTo={pickTab} close={liveFrame ? control : undefined} fit={dialog !== 'administer'} />
                    ) : tab === 'debrief' ? (
                        <div data-op-home="debrief" className="flex min-h-full flex-col motion-safe:animate-rise">
                            <DebriefPhase operation={operation} readOnly={false} />
                        </div>
                    ) : (
                        <OrderTab key={tab} tab={tab} operation={operation} abilities={abilities} orders={orders[tab]} timeZone={timeZone} zone={zone} onEditDetails={editDetails}
                            onAdminister={abilities.staff ? () => setDialog('administer') : undefined}
                            scopeBar={scopeShows ? <SeriesScopeBar scope={scope} onScope={pickScope} saved={seriesSaved} /> : null} />
                    )}
                </div>
            </div>
           </OrderWriteProvider>
          </MemberChipGuestsContext>
        </WikiReaderEnvContext>
    );
};

/**
 * One of the order's five tabs. S, M and E carry the order itself: after go-live the frozen line and "Issue an
 * order" sit at the top. A and C stay editable while live; their bodies are the existing sections until their
 * slices redraw them, so nothing an operation can do goes missing in between.
 */
function OrderTab({ tab, operation, abilities, orders, timeZone, zone, onEditDetails, onAdminister, scopeBar }: {
    tab: OperationOrderSection;
    operation: HydratedOperation;
    abilities: OpAbilities;
    orders: HydratedOperation['log'];
    timeZone?: string | null;
    zone: string;
    onEditDetails?: () => void;
    /** The gear (who can see it, deputies, allies…): the staff only. */
    onAdminister?: () => void;
    /** "This one | The series", where the series' brief is edited: S, M and C. E and A hold what each instance keeps for itself. */
    scopeBar: ReactNode;
}) {
    const list = orders ?? [];
    return (
        <section
            data-op-home={tab}
            aria-label={TAB_WORDS[tab]}
            className="@container flex min-h-full flex-col gap-4 px-4 py-5 @min-[40rem]:px-6 motion-safe:animate-rise"
            data-testid={`op-tab-body-${tab}`}
            data-frozen={abilities.prelive ? undefined : ''}
        >
            {(tab === 'situation' || tab === 'mission' || tab === 'command') && scopeBar}
            {(tab === 'situation' || tab === 'mission' || tab === 'execution') && (
                <OrderFrozenBar operation={operation} abilities={abilities} section={tab} orders={list} />
            )}
            {tab === 'situation' && <SituationSection operation={operation} abilities={abilities} orders={list} timeZone={timeZone} zone={zone} onEditDetails={onEditDetails} />}
            {tab === 'mission' && <MissionSection operation={operation} abilities={abilities} orders={list} timeZone={timeZone} />}
            {tab === 'execution' && <ExecutionSection operation={operation} abilities={abilities} orders={list} timeZone={timeZone} />}
            {tab === 'admin' && (
                <>
                    <OrderFrozenBar operation={operation} abilities={abilities} section="admin" orders={list} editable />
                    <AdminSection operation={operation} abilities={abilities} orders={list} timeZone={timeZone} />
                </>
            )}
            {tab === 'command' && (
                <>
                    <OrderFrozenBar operation={operation} abilities={abilities} section="command" orders={list} editable />
                    <CommandSection operation={operation} abilities={abilities} orders={list} timeZone={timeZone} onManageDeputies={onAdminister} />
                </>
            )}
        </section>
    );
}

export default OperationDetailView;
