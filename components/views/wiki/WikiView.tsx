import React, { useState, useMemo, useCallback, useEffect } from 'react';
import { useData } from '../../../contexts/DataContext';
import { useConfig } from '../../../contexts/ConfigContext';
import { useAuth } from '../../../contexts/AuthContext';
import { useNavigation } from '../../../contexts/NavigationContext';
import { WikiProvider, useWiki } from '../../../contexts/WikiContext';
import { JUMP_TO_EVENT, useViewGateContext } from '../../../hooks/useJumpTo';
import { formatAddress, type WikiTab } from '../../../lib/addressable';
import { WIKI_NAV, visibleSections } from '../../../lib/moduleNav';
import { primeWikiPageDetail, useWikiPageDetail } from '../../../hooks/useWikiPageDetail';
import { WikiPage } from '../../../types';
import WikiPageTree from './WikiPageTree';
import WikiPageContent, { type WikiSaveAnswer } from './WikiPageContent';
import WikiNewPage, { type WikiNewPageStart } from './WikiNewPage';
import WikiHomePage from './WikiHomePage';
import WikiWanted from './WikiWanted';
import WikiTools from './WikiTools';
import { WikiReaderEnvContext, type WikiReaderEnv } from './reader/wikiReaderEnv';
import { wikiClearanceDoorOpen, wikiPagesWords } from './reader/wikiReaderModel';
import type { WikiReaderHandlers } from './reader/WikiReaderPage';
import Modal from '../../shared/ui/surface/Modal';
import ModuleHeader, { type ModuleSection } from '../../shared/ui/surface/ModuleHeader';
import ActionButton from '../../shared/ui/surface/ActionButton';
import { commandKeyWords } from '../../../lib/readerKeys';
import { usePendingAct } from '../../shared/ui/surface/usePendingAct';
import PageBody from '../../shared/ui/surface/PageBody';
import { WIKI_READ_COLUMN } from './wikiColumn';

/**
 * The Wiki. Home and Wanted are the module's pages under the kit ModuleHeader ("Wiki", the count of pages the reader may
 * read, Jump, Edit home on Home for wiki:edit_page, and New page); a page is a record page (its own PageBar, WikiReaderPage;
 * a partner's shared page its own, WikiPartnerPage). The tree rail sits beside every page of the module and opens as a sheet
 * on a phone. Every read is the Wiki's own (contexts/WikiContext.tsx), made only while this view is open. Where the reader
 * is (the section, the page, the heading it scrolls to) is NavigationContext's, so it is the address
 * (`?view=wiki&tab=wanted`, `?view=wiki&page=<uuid>&section=<id>`).
 */

/** The Wiki's Jump is the app's Jump to, where the reader's pages lead inside the Wiki. */
const openJumpTo = () => { window.dispatchEvent(new CustomEvent(JUMP_TO_EVENT)); };

/** Every reorder paints under one key: a second move waits for the first, and a refusal takes back what waited on it. */
const ORDER_KEY = 'order';

const WikiView: React.FC = () => (
    <WikiProvider>
        <WikiScreen />
    </WikiProvider>
);


function WikiScreen() {
    const { pages, pagesMeta, treeStatus, refreshTree, mark, unmark, markChecked, readBacklinks, setPathStep } = useWiki();
    const { rpcAction, operations, refreshMainState } = useData();
    const { wikiHomeConfig, updateWikiHomeConfig } = useConfig();
    const { hasPermission } = useAuth();
    const { wikiTab: section, wikiPageId: selectedPageId, wikiHeading, wikiReopenSeq, openWiki, openMeRequest, viewUnitDetail, openFleet, openAcademy, viewOperationDetails } = useNavigation();
    const gate = useViewGateContext();

    const canCreate = hasPermission('wiki:add_page');
    const canEditPages = hasPermission('wiki:edit_page');
    const canDelete = hasPermission('wiki:delete_page');

    const [creating, setCreating] = useState<WikiNewPageStart | null>(null);
    const [isMobileTreeOpen, setIsMobileTreeOpen] = useState(false);
    // Edit home is the module bar's; the home's editor is open while this holds, on Home alone.
    const [homeEditing, setHomeEditing] = useState(false);
    // The section or the page the address names, by any road (Jump to, a chip, a notice, Back, a correction), wins over
    // New page, a partner's page and the phone's tree sheet, as openSection and openPage do; leaving From partners closes
    // a partner's page, so coming back lands on From partners itself. The same address asked again (`wikiReopenSeq`: Home
    // from Jump to while on Home, the page New page was started under) closes them as well.
    const [addressSeen, setAddressSeen] = useState({ section, page: selectedPageId, reopen: wikiReopenSeq });
    if (addressSeen.section !== section || addressSeen.page !== selectedPageId || addressSeen.reopen !== wikiReopenSeq) {
        // Home asked again while on Home (Jump to) keeps the home's editor open, so words typed and not saved stay.
        const sameAddress = addressSeen.section === section && addressSeen.page === selectedPageId;
        setAddressSeen({ section, page: selectedPageId, reopen: wikiReopenSeq });
        setCreating(null);
        setIsMobileTreeOpen(false);
        if (!sameAddress) setHomeEditing(false);
    }

    const selectedPage = useMemo(() => pages.find((p) => p.id === selectedPageId) || null, [pages, selectedPageId]);
    // A page the address names when the Wiki opens with no tree held waits for the tree before it mounts. Its own read starts
    // now, beside the tree's, and the page takes it (hooks/useWikiPageDetail.ts: only the page its tree row describes). The
    // same read and gate as the page's; judged once, as the Wiki opens.
    const [deepLink] = useState(() => (selectedPageId && pages.length === 0 ? selectedPageId : null));
    useEffect(() => (deepLink ? primeWikiPageDetail(deepLink) : undefined), [deepLink]);

    // A page change carries the title and the cover across (1m) where the browser can and motion is wanted.
    const openPage = useCallback((pageId: string | null, heading: string | null = null) => {
        setCreating(null);
        setIsMobileTreeOpen(false);
        openWiki('home', { page: pageId, heading });
    }, [openWiki]);
    const openSection = useCallback((s: WikiTab) => {
        setCreating(null);
        setIsMobileTreeOpen(false);
        openWiki(s);
    }, [openWiki]);
    const startCreate = useCallback((parentId: string | null = null, words?: string) => {
        setCreating({ parentId, words: words ?? null });
        setIsMobileTreeOpen(false);
    }, []);
    // New page sends the template, the title, the place and the classification with the words; a refusal reaches New
    // page, which says it in the server's words and keeps what was typed.
    const handleCreatePage = useCallback(async (data: Record<string, unknown>) => {
        const result = await rpcAction('wiki:create_page', { data }) as { id?: string } | undefined;
        await refreshTree();
        setCreating(null);
        if (result?.id) openWiki('home', { page: result.id });
    }, [rpcAction, refreshTree, openWiki]);

    // A save answers what happened (written, or a conflict); a failure reaches the page, which keeps the editor open
    // and says why, instead of closing it over lost changes.
    const handleSavePage = useCallback(async (id: string, data: Record<string, unknown>): Promise<WikiSaveAnswer> => {
        const answer = await rpcAction('wiki:update_page', { id, data }) as WikiSaveAnswer;
        if (!answer?.conflict) await refreshTree();
        return answer;
    }, [rpcAction, refreshTree]);

    // A move paints at once over the tree's read, each page at the place it was sent (the siblings not sent already stand
    // at theirs), merged with any move still painted; the tree reads again after (forced), and nothing waits on it. A
    // refusal takes the paint back and the tree says the server's words.
    const { act: orderAct, pending: orderPending, refusals: orderRefusals } = usePendingAct<ReadonlyMap<string, number>>({ slice: pages, send: rpcAction });
    const paintedOrder = orderPending.get(ORDER_KEY);
    const treePages = useMemo(() => (paintedOrder
        ? pages.map((p) => { const at = paintedOrder.get(p.id); return at === undefined || at === p.sortOrder ? p : { ...p, sortOrder: at }; })
        : pages), [pages, paintedOrder]);
    const handleReorderPages = useCallback((updates: { id: string; sortOrder: number }[]) => {
        const paint = new Map([...(orderPending.get(ORDER_KEY) ?? []), ...updates.map((u) => [u.id, u.sortOrder] as const)]);
        void orderAct({ key: ORDER_KEY, paint, action: 'wiki:reorder_pages', payload: { pages: updates }, reconcile: refreshTree });
    }, [orderAct, orderPending, refreshTree]);

    // The server refuses a page with pages under it, in words; the page shows them.
    const handleDeletePage = useCallback(async (id: string) => {
        await rpcAction('wiki:delete_page', { id });
        await refreshTree();
        if (selectedPageId === id) openWiki('home');
    }, [rpcAction, refreshTree, selectedPageId, openWiki]);


    // What a chip in a page's prose may do here: the door only where the member may file a clearance request (Me ›
    // Requests drawn: People Ops on, never a Client), Write it only for wiki:add_page.
    const mayRequestClearance = wikiClearanceDoorOpen(gate.features as Parameters<typeof wikiClearanceDoorOpen>[0], gate.isClient);
    const sourceParentId = selectedPage?.parentPageId ?? null;
    const env = useMemo<WikiReaderEnv>(() => ({
        openPage: (id) => openPage(id),
        pageHref: (id) => formatAddress('/', { view: 'wiki', entity: { kind: 'page', id } }),
        ...(canCreate ? { writePage: (label: string) => startCreate(sourceParentId, label) } : {}),
        ...(mayRequestClearance ? { requestClearance: () => openMeRequest('clearance') } : {}),
        openUnit: (id) => viewUnitDetail(id),
        openHull: (id) => openFleet(null, id),
        openCourse: (id) => openAcademy(null, { record: { kind: 'course', id } }),
        // An operation the board holds opens in place; any other by its address.
        openOperation: (id) => {
            const op = (operations ?? []).find((o) => o.id === id);
            if (op) viewOperationDetails(op);
            else window.location.assign(formatAddress('/', { entity: { kind: 'operation', id } }));
        },
    }), [openPage, canCreate, startCreate, sourceParentId, mayRequestClearance, openMeRequest, viewUnitDetail, openFleet, openAcademy, operations, viewOperationDetails]);

    const pagesButton = (
        <ActionButton variant="ghost" size="sm" className="md:hidden max-md:min-h-11" icon={<i className="fa-solid fa-sitemap" aria-hidden="true" />} onClick={() => setIsMobileTreeOpen(true)}>
            Pages
        </ActionButton>
    );

    const reader: WikiReaderHandlers = {
        mark, unmark,
        ...(canEditPages ? { markChecked } : {}),
        loadBacklinks: readBacklinks,
        setPathStep,
        openHome: () => openSection('home'),
        barExtra: pagesButton,
    };

    // The tree's state as Home must draw it: the rail's rule, so the two agree. A tree already held stays drawn
    // after a failed refresh; with none held, a failed read is "unavailable", never an empty wiki.
    const pagesStatus = pages.length > 0 ? 'ready' : treeStatus;
    const retryPages = () => { void refreshTree(); };

    const tree = pagesStatus === 'unavailable' ? (
        <div className="flex flex-col items-start gap-2 px-2 py-3 text-[12.5px] text-mute" data-wiki-tree-unavailable="">
            <span>The page list is unavailable.</span>
            <ActionButton variant="ghost" size="sm" onClick={retryPages}>Try again</ActionButton>
        </div>
    ) : pagesStatus === 'loading' ? (
        // Never "No pages yet" for a list not read yet.
        <div className="animate-pulse space-y-2 px-2 py-3" aria-busy="true" data-wiki-tree-loading="">
            {[0, 1, 2].map((i) => <div key={i} className="h-4 rounded-sm bg-panel-2" />)}
        </div>
    ) : (
        <WikiPageTree
            pages={treePages}
            selectedPageId={selectedPageId}
            onSelect={(page: WikiPage) => openPage(page.id)}
            onAddChild={canCreate ? startCreate : undefined}
            onReorder={canEditPages ? handleReorderPages : undefined}
            refusal={canEditPages ? orderRefusals.get(ORDER_KEY) ?? null : null}
            canEdit={canCreate}
        />
    );

    // The module's sections are lib/moduleNav.ts WIKI_NAV (the header, its phone sheet and ⌘K read the one list). A
    // section the viewer may not open (Tools without wiki:edit_page, from an address) is Home: hidden, never a dead page.
    const visible = visibleSections(WIKI_NAV, gate);
    const shownSection: WikiTab = visible.some((s) => s.key === section) ? section : 'home';
    const onModulePage = !selectedPageId && !creating;
    // Edit home only on Home and only for who may edit it: anywhere else (New page, a page, another section) it is shut.
    const onHome = onModulePage && shownSection === 'home';
    const mayEditHome = onHome && canEditPages;
    if (homeEditing && !mayEditHome) setHomeEditing(false);
    const sections: ModuleSection[] = visible.map((s) => ({
        key: s.key, label: s.label, icon: s.icon, purpose: s.purpose,
        current: onModulePage && shownSection === s.key,
        onSelect: () => openSection(s.key as WikiTab),
    }));
    const meta = pagesMeta ? wikiPagesWords(pagesMeta.returned, pagesMeta.saturated) : null;

    // The rail widens with the room: 212px from md, and 256px only from 2xl (1536px), where the article beside the
    // expanded shell still keeps 760px for a template page's infobox beside its words (styles/wiki.css, wk-frame).
    const rail = (
        <aside className="hidden md:flex md:w-[212px] 2xl:w-[256px] shrink-0 flex-col border-r border-line-2 bg-chrome" aria-label="Pages">
            {/* The rail's label is a group label beside the page, not a card header: quiet. */}
            <p className="m-0 px-4 pt-4 pb-2 font-mono text-[9.5px] font-medium uppercase tracking-[0.14em] text-dim">Pages</p>
            <div className="flex-1 overflow-y-auto px-2 pb-2 custom-scrollbar">{tree}</div>
            <button
                type="button"
                onClick={() => openJumpTo()}
                className="flex items-center gap-2 border-t border-line-2 px-4 py-3 text-[12px] text-mute hover:text-ink outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-accent-line"
            >
                <i className="fa-solid fa-magnifying-glass text-[10px]" aria-hidden="true" />
                Jump
                <span className="ml-auto rounded-[3px] border border-line px-1 py-0.5 font-mono text-[9px] text-faint">{commandKeyWords('K')}</span>
            </button>
        </aside>
    );

    let content: React.ReactNode;
    if (creating) {
        content = <WikiNewPage key={`${creating.parentId ?? ''}#${creating.words ?? ''}`} start={creating} allPages={pages} onCreate={handleCreatePage} onCancel={() => setCreating(null)} />;
    } else if (selectedPage) {
        content = (
            <WikiPageContent
                key={selectedPage.id}
                page={selectedPage}
                allPages={pages}
                canEdit={canEditPages}
                canDelete={canDelete}
                onSave={handleSavePage}
                onDelete={handleDeletePage}
                reader={reader}
                section={wikiHeading}
                call={rpcAction}
            />
        );
    } else if (selectedPageId) {
        // A page the address names that the reader's tree does not hold (a tree cut at its size, a page made a moment ago,
        // or one that is missing, another org's or not theirs to read): its own read decides, and the last three are the
        // ONE 404.
        content = (
            <WikiPageOutsideTree
                key={selectedPageId}
                id={selectedPageId}
                allPages={pages}
                canEdit={canEditPages}
                canDelete={canDelete}
                onSave={handleSavePage}
                onDelete={handleDeletePage}
                reader={reader}
                section={wikiHeading}
                call={rpcAction}
                onHome={() => openSection('home')}
            />
        );
    } else if (shownSection === 'tools') {
        // The Wiki's own export and import (moved from the console's Data page), for wiki:edit_page alone.
        content = (
            <div className="px-4 py-4 md:px-8 md:py-6 lg:py-8">
                <WikiTools pagesWords={meta} canExport={canEditPages} canImport={canCreate && canEditPages} />
            </div>
        );
    } else if (shownSection === 'wanted') {
        content = (
            <div className="px-4 py-4 md:px-8 md:py-6 lg:py-8">
                <PageBody width="read" gutter={false} data-wiki-wanted-body="">
                    <WikiWanted onOpenPage={(id) => openPage(id)} onWrite={canCreate ? (label) => startCreate(null, label) : undefined} />
                </PageBody>
            </div>
        );
    } else {
        content = (
            <div className="px-4 py-4 md:px-8 md:py-6 lg:py-8">
                <WikiHomePage
                    config={wikiHomeConfig}
                    visiblePages={pages}
                    pagesCut={pagesMeta?.saturated === true}
                    pagesStatus={pagesStatus}
                    onRetryPages={retryPages}
                    onRetryConfig={() => { void refreshMainState(); }}
                    canEdit={canEditPages}
                    editing={homeEditing}
                    onEditing={setHomeEditing}
                    onOpenPage={(id) => openPage(id)}
                    onOpenWanted={() => openSection('wanted')}
                    onSaveConfig={updateWikiHomeConfig}
                />
            </div>
        );
    }

    return (
        <WikiReaderEnvContext value={env}>
            <div className="flex h-full flex-col bg-ground" data-testid="wiki-view">
                {(!selectedPage || creating) && (
                    <ModuleHeader
                        icon="fa-book-open"
                        title="Wiki"
                        sectionsLabel="Wiki"
                        sections={sections}
                        meta={meta}
                        // Edit home is one of the page's other acts: a quiet button from md, the More menu on a phone, so
                        // Pages, Jump and New page keep the phone's row (an editor who adds pages overflowed 390px).
                        more={mayEditHome && !homeEditing ? [{ key: 'edit-home', label: 'Edit home', icon: 'fa-pen-to-square', onSelect: () => setHomeEditing(true) }] : undefined}
                        actions={(
                            <>
                                {pagesButton}
                                <ActionButton variant="ghost" size="sm" icon={<i className="fa-solid fa-magnifying-glass" aria-hidden="true" />} onClick={() => openJumpTo()}>Jump</ActionButton>
                                {canCreate && (
                                    <ActionButton variant="primary" size="sm" icon={<i className="fa-solid fa-plus" aria-hidden="true" />} onClick={() => startCreate(null)}>New page</ActionButton>
                                )}
                            </>
                        )}
                    />
                )}
                <div className="flex min-h-0 flex-1">
                    {rail}
                    <main className="min-w-0 flex-1 overflow-y-auto custom-scrollbar" data-wiki-scroll="">
                        {treeStatus === 'loading' && pages.length === 0 && !creating ? (
                            <PageBody width="read" className="space-y-4 py-4 md:py-6 lg:py-8 animate-pulse" aria-busy="true">
                                <div className="h-7 bg-panel rounded-sm w-48" />
                                <div className="h-4 bg-panel rounded-sm w-full" />
                                <div className="h-4 bg-panel rounded-sm w-2/3" />
                            </PageBody>
                        ) : content}
                    </main>
                </div>

                {/* The phone's tree: the kit Modal's sheet, mounted only while open. */}
                {isMobileTreeOpen && (
                    <Modal open onClose={() => setIsMobileTreeOpen(false)} title="Pages" bodyClassName="px-3! max-md:pb-[max(18px,var(--bar-inset-bottom))]">
                        {tree}
                    </Modal>
                )}

            </div>
        </WikiReaderEnvContext>
    );
}

type OutsideTreeProps = Omit<React.ComponentProps<typeof WikiPageContent>, 'page'> & { id: string; onHome: () => void };

/** A page outside the reader's tree, read by its id: the page when the read answers it, else its state in words. */
function WikiPageOutsideTree({ id, onHome, ...rest }: OutsideTreeProps) {
    const detail = useWikiPageDetail(id);
    if (detail.status === 'ready' && detail.page) {
        return <WikiPageContent {...rest} page={{ ...detail.page, sortOrder: 0 }} />;
    }
    return (
        <div className="px-4 py-4 md:px-8 md:py-6 lg:py-8" data-wiki-page-state={detail.status}>
            {detail.status === 'loading' ? (
                <div className={`${WIKI_READ_COLUMN} space-y-4 animate-pulse`} aria-busy="true">
                    <div className="h-7 w-48 rounded-sm bg-panel" />
                    <div className="h-4 w-full rounded-sm bg-panel" />
                </div>
            ) : (
                <div className="flex flex-wrap items-center gap-3 text-[13px] text-mute">
                    <span>{detail.status === 'notFound' ? 'That page is not available.' : "Couldn't load this page."}</span>
                    {detail.status === 'notFound'
                        ? <ActionButton variant="ghost" size="sm" onClick={onHome}>Wiki home</ActionButton>
                        : <ActionButton variant="ghost" size="sm" onClick={detail.reload}>Try again</ActionButton>}
                </div>
            )}
        </div>
    );
}

export default WikiView;
